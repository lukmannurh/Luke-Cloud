/**
 * Virtual file system on Supabase Postgres.
 * Every query is scoped to the signed-in user and row-level security
 * enforces the same rule in the database. Delete is a soft delete:
 * nodes move to Trash for 30 days, sharing stops, and only permanent
 * delete (from Trash) removes Telegram chunks through the server API.
 */
import type { VFSNode } from '../../types';
import { supabase } from './supabaseClient';
import { parseParts } from './download.service';
import { tOutside } from '../preferences';
import { cleanNodeName, fetchWithTimeout, uniqueCopyName } from '../robust';

export const TRASH_RETENTION_DAYS = 30;

const NODE_COLUMNS =
  'id,name,path,parent_id,size,is_folder,telegram_channel_id,raw_ref,' +
  'user_id,is_shared,is_deleted,deleted_at,mime_type,trash_batch';

export function sanitizeParentId(pid?: string | null): string | null {
  if (!pid || pid === 'root' || pid === 'null' || pid === 'undefined' || pid.trim() === '') {
    return null;
  }
  return pid;
}

const ensuredUsers = new Set<string>();

export async function ensureUserExistsInDB(userId: string, email?: string, name?: string) {
  if (!userId || ensuredUsers.has(userId)) return;
  try {
    const { data: existingUser } = await supabase.from('user').select('id').eq('id', userId).maybeSingle();
    if (!existingUser) {
      await supabase.from('user').upsert({
        id: userId,
        name: name || email?.split('@')[0] || 'User',
        email: email || `${userId}@guest.local`,
        username: email?.split('@')[0] || `user_${userId.substring(0, 6)}`,
        emailVerified: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }, { onConflict: 'id' });
    }
    // Once per session is enough; this used to run (a SELECT, plus
    // an auth round-trip in getUserId) on every directory load and
    // every file operation.
    ensuredUsers.add(userId);
  } catch (err) {
    console.warn('[VFS] ensureUserExistsInDB:', err);
  }
}

class VFSService {
  private pendingFolderCreations = new Map<string, Promise<VFSNode>>();

  private async getUserId(overrideUserId?: string): Promise<string> {
    if (overrideUserId) {
      await ensureUserExistsInDB(overrideUserId);
      return overrideUserId;
    }
    // Local session first (no network): the id only scopes queries,
    // row-level security in Postgres is the actual enforcement.
    // getUser() (a network validation) is the fallback.
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.id) {
      await ensureUserExistsInDB(
        session.user.id, session.user.email,
        session.user.user_metadata?.full_name || session.user.user_metadata?.name,
      );
      return session.user.id;
    }
    const { data: { user } } = await supabase.auth.getUser();
    if (user?.id) {
      await ensureUserExistsInDB(
        user.id, user.email, user.user_metadata?.full_name || user.user_metadata?.name,
      );
      return user.id;
    }
    throw new Error(tOutside('unauthorizedVfs'));
  }

  private mapRowToNode(row: any): VFSNode {
    let rawRefObj: any = null;
    if (row.raw_ref) {
      if (typeof row.raw_ref === 'string') {
        try { rawRefObj = JSON.parse(row.raw_ref); } catch { rawRefObj = null; }
      } else {
        rawRefObj = row.raw_ref;
      }
    }
    const chunks = parseParts(rawRefObj);
    return {
      id: row.id,
      name: row.name || 'Untitled',
      type: row.is_folder ? 'folder' : 'file',
      path: row.path,
      parentId: row.parent_id && row.parent_id !== 'root' ? row.parent_id : 'root',
      userId: row.user_id,
      isShared: !!row.is_shared,
      isDeleted: !!row.is_deleted,
      deletedAt: row.deleted_at || null,
      trashBatch: row.trash_batch || null,
      size: Number(row.size) || 0,
      mimeType: row.mime_type || rawRefObj?.mimeType || undefined,
      telegramChannelId: row.telegram_channel_id || rawRefObj?.channelId || null,
      telegramMessageId: rawRefObj?.messageId || chunks[0]?.messageId || 0,
      createdAt: rawRefObj?.createdAt || row.created_at || new Date().toISOString(),
      modifiedAt: rawRefObj?.modifiedAt || row.updated_at || new Date().toISOString(),
      rawRef: rawRefObj,
      encryption: rawRefObj?.encryption || null,
      parts: chunks as any,
      blocks: chunks as any,
      children: [],
    };
  }

  private async fetchNodes(userId: string, deleted: boolean): Promise<VFSNode[]> {
    const rows: any[] = [];
    for (let from = 0; ; from += 1000) {
      let query = supabase.from('vfs_nodes').select(NODE_COLUMNS).eq('user_id', userId);
      query = deleted
        ? query.eq('is_deleted', true)
        : query.or('is_deleted.eq.false,is_deleted.is.null');
      const page = await query.range(from, from + 999);
      if (page.error) throw page.error;
      rows.push(...(page.data || []));
      if (!page.data || page.data.length < 1000) break;
    }
    const nodes = rows.map((row) => this.mapRowToNode(row));
    // Single-pass tree build + folder sizes (was O(n^2): a filter
    // per folder plus a recursive size walk per folder).
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const node of nodes) {
      if (node.parentId && node.parentId !== 'root') {
        byId.get(node.parentId)?.children?.push(node.id);
      }
    }
    const sizeOf = new Map<string, number>();
    const visiting = new Set<string>();
    const computeSize = (node: VFSNode): number => {
      const cached = sizeOf.get(node.id);
      if (cached !== undefined) return cached;
      if (visiting.has(node.id)) return 0; // corrupt cycle guard
      visiting.add(node.id);
      let total = node.type === 'file' ? Number(node.size) || 0 : 0;
      for (const childId of node.children || []) {
        const child = byId.get(childId);
        if (child) total += computeSize(child);
      }
      visiting.delete(node.id);
      sizeOf.set(node.id, total);
      return total;
    };
    for (const node of nodes) {
      if (node.type === 'folder') node.size = computeSize(node);
    }
    return nodes;
  }

  async loadRegistry(_category?: string, overrideUserId?: string): Promise<VFSNode[]> {
    const userId = await this.getUserId(overrideUserId);
    return this.fetchNodes(userId, false);
  }

  /** Top-level trashed items plus every trashed node for restore logic. */
  async loadTrash(overrideUserId?: string): Promise<VFSNode[]> {
    const userId = await this.getUserId(overrideUserId);
    return this.fetchNodes(userId, true);
  }

  async getDirectoryContents(parentId: string | null, overrideUserId?: string): Promise<VFSNode[]> {
    const userId = await this.getUserId(overrideUserId);
    let query = supabase
      .from('vfs_nodes').select(NODE_COLUMNS)
      .eq('user_id', userId)
      .or('is_deleted.eq.false,is_deleted.is.null');
    const pid = sanitizeParentId(parentId);
    query = pid === null ? query.is('parent_id', null) : query.eq('parent_id', pid);
    const { data, error } = await query;
    if (error) throw error;
    return (data || []).map((row) => this.mapRowToNode(row));
  }

  async getNode(id: string | null): Promise<VFSNode | undefined> {
    if (id === 'root' || id === null) {
      return {
        id: 'root', name: 'Root', type: 'folder', path: '/', parentId: null,
        size: 0, createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString(),
        children: [],
      };
    }
    const userId = await this.getUserId();
    const { data, error } = await supabase
      .from('vfs_nodes').select(NODE_COLUMNS)
      .eq('user_id', userId).eq('id', id)
      .maybeSingle();
    if (error) throw error;
    return data ? this.mapRowToNode(data) : undefined;
  }

  async getAllFolders(overrideUserId?: string): Promise<VFSNode[]> {
    const userId = await this.getUserId(overrideUserId);
    const { data, error } = await supabase
      .from('vfs_nodes').select(NODE_COLUMNS)
      .eq('user_id', userId).eq('is_folder', true)
      .or('is_deleted.eq.false,is_deleted.is.null');
    if (error) throw error;
    return (data || []).map((row) => this.mapRowToNode(row));
  }

  async createFolder(rawName: string, parentId: string): Promise<VFSNode> {
    const name = cleanNodeName(rawName);
    if (!name) throw new Error(tOutside('folderNameInvalid'));
    const userId = await this.getUserId();
    const parent = await this.getNode(parentId);
    if (!parent || parent.isDeleted) throw new Error(tOutside('parentNotFound'));
    const path = parent.path === '/' ? `/${name}` : `${parent.path}/${name}`;
    const pid = sanitizeParentId(parentId);
    const cacheKey = `${userId}:${pid}:${name}`;
    const pending = this.pendingFolderCreations.get(cacheKey);
    if (pending) return pending;

    const creation = (async () => {
      let existingQuery = supabase
        .from('vfs_nodes').select(NODE_COLUMNS)
        .eq('user_id', userId).eq('name', name).eq('is_folder', true)
        .or('is_deleted.eq.false,is_deleted.is.null');
      existingQuery = pid === null ? existingQuery.is('parent_id', null) : existingQuery.eq('parent_id', pid);
      const { data: existing } = await existingQuery;
      if (existing && existing.length > 0) return this.mapRowToNode(existing[0]);

      const { data, error } = await supabase
        .from('vfs_nodes')
        .insert({
          id: crypto.randomUUID(), name, path, parent_id: pid,
          is_folder: true, user_id: userId, is_deleted: false, deleted_at: null,
          raw_ref: { createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() },
        })
        .select().single();
      if (error) throw error;
      return this.mapRowToNode(data);
    })();

    this.pendingFolderCreations.set(cacheKey, creation);
    try {
      return await creation;
    } finally {
      this.pendingFolderCreations.delete(cacheKey);
    }
  }

  async addFile(fileNode: Omit<VFSNode, 'children'>): Promise<VFSNode> {
    const userId = await this.getUserId();
    const parent = await this.getNode(fileNode.parentId || 'root');
    if (!parent || parent.isDeleted) throw new Error(tOutside('parentNotFound'));
    const pid = sanitizeParentId(fileNode.parentId);

    fileNode.name = cleanNodeName(fileNode.name) || 'Untitled';
    // Rename duplicates as "name (1).ext", "name (2).ext", ...
    // One query for sibling names (was one query per candidate name).
    let siblingQuery = supabase
      .from('vfs_nodes').select('name')
      .eq('user_id', userId).eq('is_folder', false)
      .or('is_deleted.eq.false,is_deleted.is.null');
    siblingQuery = pid === null
      ? siblingQuery.is('parent_id', null)
      : siblingQuery.eq('parent_id', pid);
    const { data: siblings } = await siblingQuery;
    const taken = new Set((siblings || []).map((r: any) => r.name));
    fileNode.name = uniqueCopyName(fileNode.name, taken, false);
    const path = parent.path === '/' ? `/${fileNode.name}` : `${parent.path}/${fileNode.name}`;

    const chunks = fileNode.rawRef?.chunks || [];
    const channelId = fileNode.telegramChannelId || fileNode.rawRef?.channelId || null;
    const rawRef = {
      ...(fileNode.rawRef || { provider: 'telegram', chunks }),
      channelId,
      chunks,
      messageId: fileNode.rawRef?.messageId || chunks[0]?.messageId || null,
      createdAt: fileNode.createdAt || new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from('vfs_nodes')
      .insert({
        id: fileNode.id || crypto.randomUUID(),
        name: fileNode.name,
        path,
        parent_id: pid,
        is_folder: false,
        size: Math.round(Number(fileNode.size)) || 0,
        mime_type: fileNode.mimeType || 'application/octet-stream',
        user_id: String(userId),
        telegram_channel_id: channelId,
        is_deleted: false,
        deleted_at: null,
        is_shared: false,
        raw_ref: rawRef,
      })
      .select().single();
    if (error) throw error;
    return this.mapRowToNode(data);
  }

  private collectSubtree(nodes: VFSNode[], rootId: string): VFSNode[] {
    const byId = new Map(nodes.map((n) => [n.id, n]));
    const childrenOf = new Map<string, VFSNode[]>();
    for (const node of nodes) {
      const pid = node.parentId || 'root';
      const list = childrenOf.get(pid);
      if (list) list.push(node); else childrenOf.set(pid, [node]);
    }
    const collected: VFSNode[] = [];
    const seen = new Set<string>();
    const stack = [rootId];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      const node = byId.get(id);
      if (!node) continue;
      seen.add(id);
      collected.push(node);
      for (const child of childrenOf.get(id) || []) stack.push(child.id);
    }
    return collected;
  }

  /** Soft delete: node and its contents move to Trash as one batch. */
  async deleteNode(nodeId: string): Promise<{ batch: string; nodes: VFSNode[] }> {
    // Revoke capability links for the subtree first (best effort;
    // the share RPCs also exclude trashed nodes).
    try { await supabase.rpc('revoke_share_links', { p_node_id: nodeId }); } catch { /* ignore */ }
    if (nodeId === 'root') throw new Error(tOutside('rootProtected'));
    const userId = await this.getUserId();
    const nodes = await this.fetchNodes(userId, false);
    const subtree = this.collectSubtree(nodes, nodeId);
    if (!subtree.length) throw new Error(tOutside('nodeNotFound'));
    const batch = crypto.randomUUID();
    const { error } = await supabase
      .from('vfs_nodes')
      .update({
        is_deleted: true,
        deleted_at: new Date().toISOString(),
        trash_batch: batch,
        is_shared: false,
      })
      .eq('user_id', userId)
      .in('id', subtree.map((n) => n.id));
    if (error) throw error;
    return { batch, nodes: subtree };
  }

  /** Restore a whole trash batch. A root whose parent is still in
   *  Trash (or gone) returns to the top level. */
  async restoreBatch(batch: string): Promise<void> {
    const userId = await this.getUserId();
    const trashed = await this.fetchNodes(userId, true);
    const batchNodes = trashed.filter((n) => n.trashBatch === batch);
    if (!batchNodes.length) throw new Error(tOutside('nodeNotFound'));
    const batchIds = new Set(batchNodes.map((n) => n.id));
    const active = await this.fetchNodes(userId, false);
    const activeIds = new Set(active.map((n) => n.id));

    // Bulk restore (was one UPDATE per node); only orphans, whose
    // path changes individually, are updated one by one.
    const orphans: VFSNode[] = [];
    const normalIds: string[] = [];
    for (const node of batchNodes) {
      const parentId = node.parentId && node.parentId !== 'root' ? node.parentId : null;
      const orphan = parentId !== null && !batchIds.has(parentId) && !activeIds.has(parentId);
      if (orphan) orphans.push(node); else normalIds.push(node.id);
    }
    if (normalIds.length) {
      const { error } = await supabase
        .from('vfs_nodes')
        .update({ is_deleted: false, deleted_at: null, trash_batch: null })
        .eq('user_id', userId).in('id', normalIds);
      if (error) throw error;
    }
    for (const node of orphans) {
      const { error } = await supabase
        .from('vfs_nodes')
        .update({
          is_deleted: false, deleted_at: null, trash_batch: null,
          parent_id: null, path: `/${node.name}`,
        })
        .eq('user_id', userId).eq('id', node.id);
      if (error) throw error;
    }
  }

  async restoreNode(nodeId: string): Promise<void> {
    const userId = await this.getUserId();
    const trashed = await this.fetchNodes(userId, true);
    const node = trashed.find((n) => n.id === nodeId);
    if (!node) throw new Error(tOutside('nodeNotFound'));
    if (node.trashBatch) return this.restoreBatch(node.trashBatch);
    const { error } = await supabase
      .from('vfs_nodes')
      .update({ is_deleted: false, deleted_at: null, trash_batch: null })
      .eq('user_id', userId).eq('id', nodeId);
    if (error) throw error;
  }

  /** Permanent delete from Trash: Telegram chunks first (server API,
   *  owner-only), then the rows. Folder contents go with it. */
  async permanentDeleteNode(nodeId: string): Promise<void> {
    const userId = await this.getUserId();
    const trashed = await this.fetchNodes(userId, true);
    const subtree = this.collectSubtree(trashed, nodeId);
    if (!subtree.length) throw new Error(tOutside('nodeNotFound'));
    const fileNodes = subtree.filter((n) => n.type === 'file');
    let cursor = 0;
    let deleteFailure: Error | null = null;
    const deleteWorker = async () => {
      while (!deleteFailure && cursor < fileNodes.length) {
        const node = fileNodes[cursor];
        cursor += 1;
        // Fresh token per file (a big Trash can outlive one JWT);
        // on 401 refresh once and retry this file.
        for (let attempt = 0; attempt < 2; attempt++) {
          const { data: { session } } = await supabase.auth.getSession();
          if (!session?.access_token) throw new Error(tOutside('unauthorizedVfs'));
          const res = await fetchWithTimeout('/api/storage/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ nodeId: node.id }),
          }, 60_000);
          if (res.ok) break;
          if (res.status === 401 && attempt === 0) {
            await supabase.auth.refreshSession().catch(() => {});
            continue;
          }
          deleteFailure = new Error(tOutside('permanentDeleteFailed', { status: res.status }));
        }
      }
    };
    await Promise.all(Array.from(
      { length: Math.min(3, Math.max(1, fileNodes.length)) }, deleteWorker));
    if (deleteFailure) throw deleteFailure;
    const remaining = subtree.filter((n) => n.type === 'folder').map((n) => n.id);
    if (remaining.length) {
      const { error } = await supabase
        .from('vfs_nodes').delete()
        .eq('user_id', userId).in('id', remaining);
      if (error) throw error;
    }
  }

  async emptyTrash(): Promise<void> {
    const trashed = await this.loadTrash();
    const ids = new Set(trashed.map((n) => n.id));
    const roots = trashed.filter((n) => !n.parentId || n.parentId === 'root' || !ids.has(n.parentId));
    for (const root of roots) {
      await this.permanentDeleteNode(root.id);
    }
  }

  /** Permanently delete own trash older than the retention period.
   *  Runs opportunistically after sign-in; there is no server-side
   *  job with access to every user's files. */
  async purgeExpiredTrash(): Promise<number> {
    const trashed = await this.loadTrash();
    const cutoff = Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
    const expired = trashed.filter(
      (n) => n.deletedAt && new Date(n.deletedAt).getTime() < cutoff,
    );
    if (!expired.length) return 0;
    const ids = new Set(expired.map((n) => n.id));
    const roots = expired.filter((n) => !n.parentId || n.parentId === 'root' || !ids.has(n.parentId));
    let purged = 0;
    for (const root of roots) {
      await this.permanentDeleteNode(root.id);
      purged += 1;
    }
    return purged;
  }

  async moveNode(nodeId: string, newParentId: string): Promise<VFSNode> {
    if (nodeId === 'root') throw new Error(tOutside('rootProtected'));
    const userId = await this.getUserId();
    const node = await this.getNode(nodeId);
    if (!node || node.isDeleted) throw new Error(tOutside('nodeNotFound'));
    const destId = sanitizeParentId(newParentId);
    if (destId === nodeId) throw new Error(tOutside('moveIntoSelf'));
    let newParent: VFSNode | null = null;
    if (destId) {
      newParent = (await this.getNode(destId)) ?? null;
      if (!newParent || newParent.type !== 'folder' || newParent.isDeleted) {
        throw new Error(tOutside('targetFolderMissing'));
      }
      let cursor: VFSNode | null = newParent;
      while (cursor && cursor.id !== 'root') {
        if (cursor.id === nodeId) throw new Error(tOutside('moveIntoChild'));
        cursor = cursor.parentId && cursor.parentId !== 'root'
          ? ((await this.getNode(cursor.parentId)) ?? null)
          : null;
      }
    }
    const newPath = !newParent || newParent.path === '/' ? `/${node.name}` : `${newParent.path}/${node.name}`;
    const { data, error } = await supabase
      .from('vfs_nodes')
      .update({
        parent_id: destId,
        path: newPath,
        raw_ref: { ...(node.rawRef || {}), modifiedAt: new Date().toISOString() },
      })
      .eq('user_id', userId).eq('id', nodeId)
      .select().single();
    if (error) throw error;
    return this.mapRowToNode(data);
  }

  async copyNode(nodeId: string, targetParentId: string): Promise<VFSNode> {
    if (nodeId === 'root') throw new Error(tOutside('rootProtected'));
    const nodeToCopy = await this.getNode(nodeId);
    if (!nodeToCopy || nodeToCopy.isDeleted) throw new Error(tOutside('nodeNotFound'));
    const destId = sanitizeParentId(targetParentId);
    if (destId) {
      const target = await this.getNode(destId);
      if (!target || target.type !== 'folder' || target.isDeleted) {
        throw new Error(tOutside('targetFolderMissing'));
      }
      if (nodeToCopy.type === 'folder') {
        // Copying a folder into itself or its own contents would
        // recurse forever; reject like moveNode does.
        let cursor: VFSNode | null = target;
        while (cursor && cursor.id !== 'root') {
          if (cursor.id === nodeId) throw new Error(tOutside('moveIntoChild'));
          cursor = cursor.parentId && cursor.parentId !== 'root'
            ? ((await this.getNode(cursor.parentId)) ?? null)
            : null;
        }
      }
    }
    if (nodeToCopy.type === 'folder') {
      // Snapshot children BEFORE creating the clone, so copying to
      // the same parent never tries to copy the clone into itself.
      const children = await this.getDirectoryContents(nodeToCopy.id);
      // Same-parent copy gets "A (1)", never a silent merge into A
      // (createFolder returns the existing folder for a taken name).
      const siblings = await this.getDirectoryContents(destId);
      const taken = new Set(siblings.map((n) => n.name));
      const cloneName = uniqueCopyName(nodeToCopy.name, taken, true);
      const clonedFolder = await this.createFolder(cloneName, targetParentId);
      for (const child of children) {
        await this.copyNode(child.id, clonedFolder.id);
      }
      return clonedFolder;
    }
    return this.addFile({
      ...nodeToCopy,
      id: crypto.randomUUID(),
      isShared: false,
      parentId: targetParentId,
      createdAt: new Date().toISOString(),
      modifiedAt: new Date().toISOString(),
    });
  }

  async renameNode(nodeId: string, rawName: string): Promise<VFSNode> {
    const newName = cleanNodeName(rawName);
    if (!newName) throw new Error(tOutside('nameInvalid'));
    if (nodeId === 'root') throw new Error(tOutside('rootProtected'));
    const userId = await this.getUserId();
    const node = await this.getNode(nodeId);
    if (!node || node.isDeleted) throw new Error(tOutside('nodeNotFound'));
    const parentPath = node.path.substring(0, node.path.lastIndexOf('/'));
    const newPath = parentPath === '' ? `/${newName}` : `${parentPath}/${newName}`;
    const { data, error } = await supabase
      .from('vfs_nodes')
      .update({
        name: newName,
        path: newPath,
        raw_ref: { ...(node.rawRef || {}), modifiedAt: new Date().toISOString() },
      })
      .eq('user_id', userId).eq('id', nodeId)
      .select().single();
    if (error) throw error;
    return this.mapRowToNode(data);
  }
}

export const vfsSupabase = new VFSService();
