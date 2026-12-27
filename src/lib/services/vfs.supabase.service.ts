import { VFSNode } from '../../types';
import { supabase } from './supabaseClient';
import { retrieveCredential, storeCredential } from './storage.service';
import { parseParts } from './download.service';

export function sanitizeParentId(pid?: string | null): string | null {
  if (!pid || pid === 'root' || pid === 'null' || pid === 'undefined' || pid.trim() === '') {
    return null;
  }
  return pid;
}

export async function ensureUserExistsInDB(userId: string, email?: string, name?: string) {
  if (!userId) return;
  try {
    const { data: existingUser } = await supabase.from('user').select('id').eq('id', userId).maybeSingle();
    if (!existingUser) {
      const userPayload: any = {
        id: userId,
        name: name || email?.split('@')[0] || 'User',
        email: email || `${userId}@guest.local`,
        username: email?.split('@')[0] || `user_${userId.substring(0, 6)}`,
        emailVerified: true,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      await supabase.from('user').upsert(userPayload, { onConflict: 'id' });
    }
  } catch (err) {
    console.warn('[VFS] ensureUserExistsInDB notice:', err);
  }
}

/**
 * Isolated Virtual File System (VFS) Service - Supabase Postgres Edition
 * Enforces rigid multi-tenant storage isolation.
 */
class VFSService {
  private pendingFolderCreations = new Map<string, Promise<any>>();
  private readonly STORAGE_KEY = 'vfs_registry';
  private memoryCache: VFSNode[] | null = null;
  
  private async getUserId(overrideUserId?: string): Promise<string> {
    let userIdToReturn: string | null = null;
    let userEmailToReturn: string | undefined = undefined;
    let userNameToReturn: string | undefined = undefined;

    if (overrideUserId) {
      userIdToReturn = overrideUserId;
    } else {
      // 1. Try authoritative Supabase auth (getUser validates JWT server-side)
      try {
        const { data: { user }, error } = await supabase.auth.getUser();
        if (!error && user?.id) {
          userIdToReturn = user.id;
          userEmailToReturn = user.email;
          userNameToReturn = user.user_metadata?.full_name || user.user_metadata?.name;
        }
      } catch (e) {
        // getUser() failed, try getSession() as fallback
      }

      // 2. Fallback: try getSession() with brief retry for async init
      if (!userIdToReturn) {
        let retries = 0;
        while (retries < 5) {
          try {
            const { data: { session }, error } = await supabase.auth.getSession();
            if (!error && session?.user?.id) {
              userIdToReturn = session.user.id;
              userEmailToReturn = session.user.email;
              userNameToReturn = session.user.user_metadata?.full_name || session.user.user_metadata?.name;
              break;
            }
          } catch { /* ignore */ }
          await new Promise(r => setTimeout(r, 200));
          retries++;
        }
      }

      // 3. Dev mock session: development builds with VITE_AUTH_MODE=mock
      // only. Never honored in production.
      if (!userIdToReturn && import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock') {
        const stored = localStorage.getItem('dev_session_user');
        if (stored) {
          try {
            const guestUser = JSON.parse(stored);
            if (guestUser && guestUser.id) {
              userIdToReturn = guestUser.id;
              userEmailToReturn = guestUser.email;
              userNameToReturn = guestUser.name;
            }
          } catch { /* ignore */ }
        }
      }

      if (!userIdToReturn && import.meta.env.DEV && import.meta.env.VITE_AUTH_MODE === 'mock' && (window as any).__MOCK_SESSION_ID__) {
        userIdToReturn = (window as any).__MOCK_SESSION_ID__;
      }
    }

    if (!userIdToReturn) {
      throw new Error('Unauthorized: VFS access blocked due to missing session context.');
    }

    // GUARANTEE: Pre-hydrate user table row to satisfy foreign key vfs_nodes_user_id_fkey
    await ensureUserExistsInDB(userIdToReturn, userEmailToReturn, userNameToReturn);
    return userIdToReturn;
  }

  private filterByCategory(nodes: VFSNode[], category: string): VFSNode[] {
    const CATEGORY_IMAGES = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'];
    const CATEGORY_VIDEOS = ['mp4', 'mkv', 'webm', 'avi', 'mov', 'ogg'];
    const CATEGORY_DOCUMENTS = ['pdf', 'docx', 'txt', 'xlsx', 'csv', 'pptx', 'ipynb'];

    return nodes.filter(node => {
      if (node.type === 'folder') return false;
      const ext = node.name.split('.').pop()?.toLowerCase() || '';
      switch (category.toLowerCase()) {
        case 'images':
          return CATEGORY_IMAGES.includes(ext);
        case 'videos':
          return CATEGORY_VIDEOS.includes(ext);
        case 'documents':
          return CATEGORY_DOCUMENTS.includes(ext);
        case 'other':
          return !CATEGORY_IMAGES.includes(ext) && !CATEGORY_VIDEOS.includes(ext) && !CATEGORY_DOCUMENTS.includes(ext);
        default:
          return true;
      }
    });
  }

  /**
   * Helper to map a database row to a VFSNode object
   */
  private mapRowToNode(row: any): VFSNode {
    if (!row) return null as any;

    let rawRefObj: any = null;
    if (row.raw_ref) {
      if (typeof row.raw_ref === 'string') {
        try { rawRefObj = JSON.parse(row.raw_ref); } catch (e) { rawRefObj = null; }
      } else if (typeof row.raw_ref === 'object') {
        rawRefObj = row.raw_ref;
      }
    }

    let chunks = parseParts(rawRefObj);
    if (!chunks || chunks.length === 0) chunks = parseParts(row.blocks);
    if (!chunks || chunks.length === 0) chunks = parseParts(row.parts);
    if (!chunks) chunks = [];

    return {
      id: row.id,
      name: row.name || 'Untitled',
      type: row.is_folder ? 'folder' : 'file',
      path: row.path,
      parentId: (row.parent_id && row.parent_id !== 'root') ? row.parent_id : 'root',
      userId: row.user_id,
      isShared: !!row.is_shared,
      size: Number(row.size) || 0,
      telegramChannelId: row.telegram_channel_id || rawRefObj?.channelId || null,
      googleDriveFileId: rawRefObj?.googleDriveFileId || null,
      telegramMessageId: rawRefObj?.telegramMessageId || rawRefObj?.messageId || chunks[0]?.messageId || 0,
      createdAt: rawRefObj?.createdAt || row.created_at || new Date().toISOString(),
      modifiedAt: rawRefObj?.modifiedAt || row.updated_at || new Date().toISOString(),
      rawRef: rawRefObj,
      parts: chunks,
      blocks: chunks,
      telegramFileId: row.telegram_file_id || row.telegramfileid || null,
      telegram_file_id: row.telegram_file_id || row.telegramfileid || null,
      children: []
    } as any;
  }

  async loadRegistry(category?: string, overrideUserId?: string): Promise<VFSNode[]> {
    if (import.meta.env.MODE === 'test') {
      if (this.memoryCache) return this.memoryCache;
      const data = await retrieveCredential(this.STORAGE_KEY as any);
      if (data) {
        this.memoryCache = JSON.parse(data);
        return this.memoryCache!;
      }
      const rootNode: VFSNode = {
        id: 'root', name: 'Root', type: 'folder', path: '/', parentId: null, size: 0,
        createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString()
      };
      this.memoryCache = [rootNode];
      await storeCredential(this.STORAGE_KEY as any, JSON.stringify(this.memoryCache));
      return this.memoryCache;
    }

    const userId = await this.getUserId(overrideUserId);

    // Strict isolation rule: ALWAYS append .eq('user_id', userId)
    const data: any[] = [];
    let error: any = null;
    for (let from = 0; ; from += 1000) {
      const page = await supabase
        .from('vfs_nodes')
        .select('*')
        .eq('user_id', userId)
        .or('is_deleted.eq.false,is_deleted.is.null')
        .range(from, from + 999);
      if (page.error) { error = page.error; break; }
      data.push(...(page.data || []));
      if (!page.data || page.data.length < 1000) break;
    }
      
    if (error) {
      console.error('[FATAL] Supabase getNodes (loadRegistry) error:', error);
      throw error;
    }
    
    // If empty, return empty
    if (!data || data.length === 0) {
      return [];
    }
    
    let nodes = data.map(row => {
      try {
        return this.mapRowToNode(row);
      } catch (err) {
        console.error('[VFS] Failed to map row:', row, err);
        return null;
      }
    }).filter(node => node !== null);
    if (category) {
      nodes = this.filterByCategory(nodes, category);
    }
    
    // Reconstruct children arrays for memory-compatibility
    const nodeMap = new Map<string, VFSNode>();
    nodes.forEach(n => nodeMap.set(n.id, n));
    nodes.forEach(n => {
      if (n.type === 'folder') {
        n.children = nodes.filter(child => child.parentId === n.id).map(child => child.id);
      }
    });
    
    // Add recursive folder size calculation
    const calculateSize = (nodeId: string): number => {
      const node = nodeMap.get(nodeId);
      if (!node) return 0;
      if (node.type === 'file') return Number(node.size) || 0;
      let total = 0;
      if (node.children) {
        node.children.forEach(childId => {
          total += calculateSize(childId);
        });
      }
      return total;
    };

    nodes.forEach(n => {
      if (n.type === 'folder') {
        n.size = calculateSize(n.id);
      }
    });
    
    return nodes;
  }



  async getDirectoryContents(parentId: string | null, category?: string, overrideUserId?: string): Promise<VFSNode[]> {
    const userId = await this.getUserId(overrideUserId);
    
    let query = supabase
      .from('vfs_nodes')
      .select('*')
      .eq('user_id', userId)
      .or('is_deleted.eq.false,is_deleted.is.null');
      
    const sanitizedPid = sanitizeParentId(parentId);
    if (sanitizedPid === null) {
      query = query.is('parent_id', null);
    } else {
      query = query.eq('parent_id', sanitizedPid);
    }
      
    const { data, error } = await query;
      
    if (error) {
      console.error('[FATAL] Supabase getDirectoryContents error:', error);
      throw error;
    }
    let nodes = data.map(row => {
      try {
        return this.mapRowToNode(row);
      } catch (err) {
        console.error('[VFS] Failed to map row:', row, err);
        return null;
      }
    }).filter(node => node !== null);
    if (category) {
      nodes = this.filterByCategory(nodes, category);
    }
    return nodes;
  }

  async getNode(id: string | null): Promise<VFSNode | undefined> {
    if (id === 'root' || id === null) {
      return {
        id: 'root',
        name: 'Root',
        type: 'folder',
        path: '/',
        parentId: null,
        size: 0,
        createdAt: new Date().toISOString(),
        modifiedAt: new Date().toISOString(),
        children: []
      };
    }
    const userId = await this.getUserId();
    const { data, error } = await supabase
      .from('vfs_nodes')
      .select('*')
      .eq('user_id', userId)
      .eq('id', id)
      .maybeSingle();
      
    if (error) {
      console.error('[FATAL] Supabase getNode error:', error);
      throw error;
    }
    return data ? this.mapRowToNode(data) : undefined;
  }

  async getAllFolders(overrideUserId?: string): Promise<VFSNode[]> {
    const userId = await this.getUserId(overrideUserId);
    
    // Explicitly wake up Supabase Session to attach JWT for RLS
    const { data: { session } } = await supabase.auth.getSession();
    console.log('[VFS Auth Check] Active Session Token Present (getAllFolders):', !!session?.access_token);
    
    const { data, error } = await supabase
      .from('vfs_nodes')
      .select('*')
      .eq('user_id', userId)
      .eq('is_folder', true);
      
    if (error) {
      console.error('[FATAL] Supabase getAllFolders error:', error);
      throw error;
    }
    return data.map(this.mapRowToNode);
  }

  async createFolder(name: string, parentId: string): Promise<VFSNode> {
    const userId = await this.getUserId();
    const parent = await this.getNode(parentId);
    if (!parent) throw new Error('Parent not found');
    
    const path = parent.path === '/' ? `/${name}` : `${parent.path}/${name}`;
    const normalizedParentId = sanitizeParentId(parentId);
    const cacheKey = `${userId}:${normalizedParentId}:${name}`;

    if (this.pendingFolderCreations.has(cacheKey)) {
      return this.pendingFolderCreations.get(cacheKey)!;
    }

    const creationPromise = (async () => {
      // Boundary check to prevent duplicate folders and 409 Conflict
      let fetchQuery = supabase
        .from('vfs_nodes')
        .select('*')
        .eq('user_id', userId)
        .eq('name', name)
        .eq('is_folder', true)
        .or('is_deleted.eq.false,is_deleted.is.null');
        
      if (normalizedParentId === null) {
        fetchQuery = fetchQuery.is('parent_id', null);
      } else {
        fetchQuery = fetchQuery.eq('parent_id', normalizedParentId);
      }
      
      const { data: existingFolders } = await fetchQuery;

      if (existingFolders && existingFolders.length > 0) {
        return this.mapRowToNode(existingFolders[0]);
      }
      
      const payload = {
        id: crypto.randomUUID(),
        name,
        path,
        parent_id: normalizedParentId,
        is_folder: true,
        user_id: userId,
        is_deleted: false,
        deleted_at: null,
        raw_ref: { createdAt: new Date().toISOString(), modifiedAt: new Date().toISOString() }
      };

      const { data, error } = await supabase
        .from('vfs_nodes')
        .upsert(payload, { onConflict: 'id' })
        .select()
        .single();
        
      if (error) {
        if (error.code === '23505' || error.message?.includes('409') || error.message?.includes('duplicate key')) {
          let insertQuery = supabase
            .from('vfs_nodes')
            .select('*')
            .eq('user_id', userId)
            .eq('name', name)
            .eq('is_folder', true)
            .or('is_deleted.eq.false,is_deleted.is.null');
            
          if (normalizedParentId === null) {
            insertQuery = insertQuery.is('parent_id', null);
          } else {
            insertQuery = insertQuery.eq('parent_id', normalizedParentId);
          }
          
          const { data: fetchAfterInsert } = await insertQuery;
          if (fetchAfterInsert && fetchAfterInsert.length > 0) {
             return this.mapRowToNode(fetchAfterInsert[0]);
          }
        }
        throw error;
      }
      return this.mapRowToNode(data);
    })();

    this.pendingFolderCreations.set(cacheKey, creationPromise);
    try {
      const result = await creationPromise;
      return result;
    } finally {
      this.pendingFolderCreations.delete(cacheKey);
    }
  }

  async addFile(fileNode: Omit<VFSNode, 'children'>): Promise<VFSNode> {
    const userId = await this.getUserId();
    const parent = await this.getNode(fileNode.parentId || 'root');
    if (!parent) throw new Error('Parent not found');
    
    const pid = sanitizeParentId(fileNode.parentId);
    
    // Google Drive Style Auto-Rename for Duplicate Files
    let finalName = fileNode.name;
    let extension = '';
    const lastDot = fileNode.name.lastIndexOf('.');
    if (lastDot !== -1 && lastDot !== 0) {
      extension = fileNode.name.substring(lastDot);
      finalName = fileNode.name.substring(0, lastDot);
    }
    
    let counter = 0;
    let isNameUnique = false;
    let checkName = fileNode.name;
    
    while (!isNameUnique) {
      let fetchQuery = supabase
        .from('vfs_nodes')
        .select('id')
        .eq('user_id', userId)
        .eq('name', checkName)
        .eq('is_folder', false)
        .or('is_deleted.eq.false,is_deleted.is.null');
        
      if (pid === null) fetchQuery = fetchQuery.is('parent_id', null);
      else fetchQuery = fetchQuery.eq('parent_id', pid);
      
      const { data: existing } = await fetchQuery.maybeSingle();
      if (existing) {
        counter++;
        checkName = `${finalName} (${counter})${extension}`;
      } else {
        isNameUnique = true;
      }
    }
    fileNode.name = checkName;
    const path = parent.path === '/' ? `/${fileNode.name}` : `${parent.path}/${fileNode.name}`;
    
    // Validate and sanitize ALL insert parameters
    if (!userId || typeof userId !== 'string') throw new Error('Invalid user_id payload');
    const isUUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
    if (pid !== null && !isUUID.test(pid)) throw new Error(`Invalid parent_id UUID payload: ${pid}`);

    const chunksArray = fileNode.rawRef?.chunks || (fileNode as any).chunks || (fileNode as any).parts || (fileNode as any).blocks || [];
    const mainMsgId = fileNode.telegramMessageId || fileNode.storageRef?.message_id || fileNode.rawRef?.messageId || chunksArray[0]?.messageId;
    const channelId = fileNode.telegramChannelId || fileNode.storageRef?.channel_id || fileNode.rawRef?.channelId || null;

    const rawRefToSave = fileNode.rawRef ? {
      ...fileNode.rawRef,
      channelId: fileNode.rawRef.channelId || channelId,
      chunks: fileNode.rawRef?.chunks && fileNode.rawRef?.chunks.length > 0 ? fileNode.rawRef?.chunks : chunksArray,
      messageId: fileNode.rawRef.messageId || mainMsgId,
      createdAt: fileNode.createdAt || new Date().toISOString(),
      modifiedAt: new Date().toISOString()
    } : { 
      provider: 'telegram',
      channelId: channelId,
      chunks: chunksArray,
      messageId: mainMsgId,
      googleDriveFileId: fileNode.googleDriveFileId,
      telegramMessageId: mainMsgId,
      createdAt: fileNode.createdAt || new Date().toISOString(), 
      modifiedAt: new Date().toISOString()
    };

    const payload: any = {
        id: fileNode.id || crypto.randomUUID(),
        name: fileNode.name,
        path,
        parent_id: pid,
        is_folder: false,
        size: Math.round(Number(fileNode.size)) || 0,
        mime_type: fileNode.mimeType || 'application/octet-stream',
        user_id: String(userId),
        telegram_channel_id: channelId,
        telegram_file_id: fileNode.telegramFileId || fileNode.telegram_file_id || mainMsgId || null,
        is_deleted: false,
        deleted_at: null,
        raw_ref: rawRefToSave,
        blocks: typeof chunksArray === 'string' ? JSON.parse(chunksArray) : chunksArray,
        parts: typeof chunksArray === 'string' ? JSON.parse(chunksArray) : chunksArray
    };

    let { data, error } = await supabase
      .from('vfs_nodes')
      .upsert(payload, { onConflict: 'id' })
      .select()
      .single();
      
    if (error) {
      if (error.message?.includes('mime_type') || error.message?.includes('schema cache') || error.message?.includes('blocks') || error.code === 'PGRST204') {
        console.warn('[VFS] Schema alignment failed on insert. Retrying payload without unmapped columns...');
        const { mime_type, blocks, parts, telegram_file_id, ...fallbackPayload } = payload;
        const retry = await supabase
          .from('vfs_nodes')
          .upsert(fallbackPayload, { onConflict: 'id' })
          .select()
          .single();
        data = retry.data;
        error = retry.error;
      }
    }

    if (error) {
      console.error('[FATAL] Supabase addFile 400 Bad Request / error:', error);
      throw error;
    }
    console.log('[VFS INSERTED NODE]:', data);
    return this.mapRowToNode(data);
  }

  async deleteNode(nodeId: string, _overrideUserId?: string): Promise<VFSNode[]> {
    if (nodeId === 'root') throw new Error('System root directory cannot be deleted.');
    const userId = await this.getUserId();
    
    // Also protect by fetching the node just in case it is "Root"
    const node = await this.getNode(nodeId);
    if (node && node.name === 'Root') throw new Error('System root directory cannot be deleted.');

    // We need to return all deleted nodes to physical layer
    const nodes = await this.loadRegistry();
    const deletedNodes: VFSNode[] = [];
    
    const collectToDelete = (currentId: string) => {
      const current = nodes.find(n => n.id === currentId);
      if (current) {
        deletedNodes.push(current);
        if (current.type === 'folder' && current.children) {
          current.children.forEach(collectToDelete);
        }
      }
    };
    
    collectToDelete(nodeId);
    const idsToDelete = deletedNodes.map(n => n.id);
    
    // Delete Telegram chunk messages server-side first (best effort per file).
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.access_token) {
        for (const n of deletedNodes.filter((x) => x.type === 'file')) {
          const res = await fetch('/api/storage/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
            body: JSON.stringify({ nodeId: n.id }),
          });
          if (!res.ok) throw new Error(`Hapus file di server gagal (${res.status}). File tidak dihapus.`);
        }
      }
    } catch (e) { throw e; }

    const remainingIds = idsToDelete;
    if (remainingIds.length > 0) {
      const { error } = await supabase
        .from('vfs_nodes')
        .delete()
        .eq('user_id', userId)
        .in('id', remainingIds);
        
      if (error) {
        console.error('[FATAL] Supabase deleteNode error:', error);
        throw error;
      }
    }
    
    return deletedNodes;
  }

  async moveNode(nodeId: string, newParentId: string, _overrideUserId?: string): Promise<VFSNode> {
    if (nodeId === 'root') throw new Error('System root directory cannot be moved.');
    const userId = await this.getUserId();
    const node = await this.getNode(nodeId);
    if (node && node.name === 'Root') throw new Error('System root directory cannot be moved.');

    if (!node) throw new Error('Node not found');
    const destId = !newParentId || newParentId === 'root' ? null : newParentId;
    if (destId === nodeId) throw new Error('Folder tidak bisa dipindah ke dirinya sendiri.');
    let newParent: VFSNode | null = null;
    if (destId) {
      newParent = (await this.getNode(destId)) ?? null;
      if (!newParent || newParent.type !== 'folder') throw new Error('Folder tujuan tidak ditemukan.');
      // Tolak siklus: tujuan tidak boleh turunan node yang dipindah.
      let cursor: VFSNode | null = newParent;
      while (cursor) {
        if (cursor.id === nodeId) throw new Error('Folder tidak bisa dipindah ke dalam isinya sendiri.');
        cursor = cursor.parentId ? ((await this.getNode(cursor.parentId)) ?? null) : null;
      }
    }
    
    const newPath = !newParent || newParent.path === '/' ? `/${node.name}` : `${newParent.path}/${node.name}`;
    
    const { data, error } = await supabase
      .from('vfs_nodes')
      .update({
        parent_id: destId,
        path: newPath,
        raw_ref: { ...(node.rawRef || {}), modifiedAt: new Date().toISOString() }
      })
      .eq('user_id', userId)
      .eq('id', nodeId)
      .select()
      .single();
      
    if (error) {
      console.error('[FATAL] Supabase moveNode error:', error);
      throw error;
    }
    
    // We also should recursively update paths for children if it's a folder, 
    // but for now we update the parent reference which is the main foreign key.
    
    return this.mapRowToNode(data);
  }

  async copyNode(nodeId: string, targetParentId: string, _overrideUserId?: string): Promise<VFSNode> {
    const nodeToCopy = await this.getNode(nodeId);
    if (!nodeToCopy) throw new Error('Node not found');
    
    if (nodeToCopy.type === 'folder') {
      const clonedFolder = await this.createFolder(nodeToCopy.name, targetParentId);
      const children = await this.getDirectoryContents(nodeToCopy.id);
      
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
      modifiedAt: new Date().toISOString()
    });
  }

  async renameNode(nodeId: string, newName: string, _overrideUserId?: string): Promise<VFSNode> {
    if (nodeId === 'root') throw new Error('System root directory cannot be renamed.');
    const userId = await this.getUserId();
    const node = await this.getNode(nodeId);
    if (node && node.name === 'Root') throw new Error('System root directory cannot be renamed.');

    if (!node) throw new Error('Node not found');
    
    const oldPath = node.path;
    const parentPath = oldPath.substring(0, oldPath.lastIndexOf('/'));
    const newPath = parentPath === '' ? `/${newName}` : `${parentPath}/${newName}`;
    
    const { data, error } = await supabase
      .from('vfs_nodes')
      .update({
        name: newName,
        path: newPath,
        raw_ref: { ...(node.rawRef || {}), modifiedAt: new Date().toISOString() }
      })
      .eq('user_id', userId)
      .eq('id', nodeId)
      .select()
      .single();
      
    if (error) {
      console.error('[FATAL] Supabase renameNode error:', error);
      throw error;
    }
    return this.mapRowToNode(data);
  }
}

export const vfsSupabase = new VFSService();
