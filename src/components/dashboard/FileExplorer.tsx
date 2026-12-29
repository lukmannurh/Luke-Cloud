import { useState, useEffect, useRef, lazy, Suspense } from 'react';
import { VFSNode } from '../../types';
import { Card } from '../ui/Card';
import { ImageIcon, VideoIcon, FileAudio, FileText, FileArchive, Folder, File, Download, Copy, Edit2, Link, Info, X, MoreVertical, Play } from 'lucide-react';

import { supabase } from '../../lib/services/supabaseClient';
import { Skeleton } from '../ui/Skeleton';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { usePreferences } from '../../lib/preferences';
const FilePreview = lazy(() => import('../preview/FilePreview').then(m => ({ default: m.FilePreview })));
const DirectoryPickerModal = lazy(() => import('./DirectoryPickerModal').then(m => ({ default: m.DirectoryPickerModal })));
import { effectiveSize, encryptionOf } from '../../lib/crypto';
import { Lock } from 'lucide-react';
import { cleanNodeName, NODE_NAME_MAX } from '../../lib/robust';
import { downloadService } from '../../lib/services/download.service';
import { thumbnailEligible, thumbnailLimiter, makeThumbnailUrl } from '../../lib/thumbnail';
import { fileTypeOf } from '../../lib/file-categories';
import { useFocusTrap } from '../../lib/focus-trap';

/**
 * Lazy grid thumbnail for small plain images (see lib/thumbnail.ts
 * for the RAM budget). Fetches only when scrolled near, at most
 * THUMBNAIL_CONCURRENCY at a time; the object URL is revoked on
 * unmount. Any failure keeps the plain icon.
 */
function ImageThumbnail({ node, fallback }: { node: VFSNode; fallback: React.ReactNode }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const eligible = thumbnailEligible(node);

  useEffect(() => {
    if (!eligible || url || failed) return;
    const host = hostRef.current;
    if (!host) return;
    let cancelled = false;
    let created: string | null = null;
    const load = () => {
      thumbnailLimiter.run(async () => {
        if (cancelled) return;
        try {
          const blob = await downloadService.downloadNodeById(
            node.id, effectiveSize(node), undefined, node.mimeType);
          if (cancelled) return;
          created = await makeThumbnailUrl(blob);
          if (cancelled) {
            if (created) URL.revokeObjectURL(created);
            created = null;
            return;
          }
          if (created) setUrl(created); else setFailed(true);
        } catch {
          if (!cancelled) setFailed(true);
        }
      }).catch(() => { if (!cancelled) setFailed(true); });
    };
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        observer.disconnect();
        load();
      }
    }, { rootMargin: '200px' });
    observer.observe(host);
    return () => {
      cancelled = true;
      observer.disconnect();
      if (created) URL.revokeObjectURL(created);
    };
    // node identity/size are stable per card; url/failed latch the result
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [eligible, node.id]);

  // Revoke the kept thumbnail when the card unmounts.
  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  return (
    <div ref={hostRef} className="flex items-center justify-center w-full h-full">
      {url ? (
        <img src={url} alt="" loading="lazy" decoding="async"
          className="w-full h-full object-cover" />
      ) : fallback}
    </div>
  );
}


const getFileIconInfo = (filename: string) => {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) {
    return { icon: <ImageIcon className="w-8 h-8 text-emerald-500" />, borderColor: 'border-emerald-200' };
  }
  if (['mp4', 'webm', 'ogg', 'mkv', 'avi', 'mov'].includes(ext)) {
    return { icon: <VideoIcon className="w-8 h-8 text-cyan-500" />, borderColor: 'border-cyan-200' };
  }
  if (['mp3', 'wav', 'm4a', 'ogg', 'flac', 'aac'].includes(ext)) {
    return { icon: <FileAudio className="w-8 h-8 text-violet-500" />, borderColor: 'border-violet-200' };
  }
  if (['pdf', 'docx', 'txt', 'xlsx', 'csv', 'pptx', 'ipynb'].includes(ext)) {
    return { icon: <FileText className="w-8 h-8 text-rose-500" />, borderColor: 'border-rose-200' };
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    return { icon: <FileArchive className="w-8 h-8 text-amber-500" />, borderColor: 'border-amber-200' };
  }
  return { icon: <File className="w-8 h-8 text-slate-400" />, borderColor: 'border-slate-200' };
};

interface FileExplorerProps {
  nodes: VFSNode[];
  loading: boolean;
  onNavigateFolder: (id: string) => void;
  onDownloadFile: (fileNode: VFSNode) => void;
  onDeleteNode: (node: VFSNode) => void;
  onMoveNode: (node: VFSNode, targetFolderId: string) => void;
  onCopyNode: (node: VFSNode, targetFolderId: string) => void;
  onRenameNode: (node: VFSNode, newName: string) => void;
  onMoveToFolder?: (nodeId: string, targetFolderId: string) => void;
  isGridView?: boolean;
  highlightedNodeId?: string | null;
  initialPreviewNodeId?: string | null;
}

export function FileExplorer({
  nodes = [],
  loading,
  onNavigateFolder,
  onDownloadFile,
  onDeleteNode,
  onMoveNode,
  onCopyNode,
  onRenameNode,
  onMoveToFolder,
  isGridView = true,
  highlightedNodeId = null,
  initialPreviewNodeId = null
}: FileExplorerProps) {
  const { t, formatSize, formatDateShort } = usePreferences();
  const safeNodes = nodes || [];

  const [activeMenuNodeId, setActiveMenuNodeId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [previewNode, setPreviewNode] = useState<VFSNode | null>(null);
  const [infoNode, setInfoNode] = useState<VFSNode | null>(null);
  const [downloadConfirmNode, setDownloadConfirmNode] = useState<VFSNode | null>(null);
  const [renameNode, setRenameNode] = useState<VFSNode | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const shareBusyRef = useRef(false);
  const downloadTrapRef = useFocusTrap<HTMLDivElement>(!!downloadConfirmNode);
  const renameTrapRef = useFocusTrap<HTMLDivElement>(!!renameNode);
  const infoTrapRef = useFocusTrap<HTMLDivElement>(!!infoNode);
  const [pickerModalNode, setPickerModalNode] = useState<{ node: VFSNode, type: 'copy' | 'move' } | null>(null);
  // Incremental rendering: a folder with thousands of files used to
  // mount every card (and a Radix menu) at once. Render in pages of
  // 60 (lighter on low-spec phones); the button reveals the next page.
  const PAGE_SIZE = 60;
  const [visibleCount, setVisibleCount] = useState(PAGE_SIZE);
  const [pageKey, setPageKey] = useState('');
  const currentPageKey = `${nodes.length}:${nodes[0]?.id || ''}:${isGridView}`;
  if (pageKey !== currentPageKey) {
    setPageKey(currentPageKey);
    setVisibleCount(PAGE_SIZE);
  }

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewNode(null);
        setDownloadConfirmNode(null);
        setInfoNode(null);
        setRenameNode(null);
        setPickerModalNode(null);
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, []);

  useEffect(() => {
    if (initialPreviewNodeId) {
      const target = safeNodes.find(n => n.id === initialPreviewNodeId);
      if (target) setPreviewNode(target);
    }
  }, [initialPreviewNodeId, safeNodes]);



  if (loading) {
    return (
      <>
        <h1 className="sr-only">{t('loadingFiles')}</h1>
        {isGridView ? (
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 auto-rows-max w-full">
            {Array.from({ length: 12 }).map((_, i) => (
              <div key={i} className="w-full h-[160px] shrink-0">
                <Skeleton className="h-full w-full rounded-xl" />
              </div>
            ))}
          </div>
        ) : (
          <div className="flex flex-col w-full border border-border-subtle/40 rounded-xl overflow-hidden bg-surface-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="flex items-center p-4 border-b border-border-subtle/40">
                <Skeleton className="w-8 h-8 rounded-lg mr-4" />
                <Skeleton className="h-5 w-1/3 rounded" />
              </div>
            ))}
          </div>
        )}
      </>
    );
  }


  if (nodes.length === 0) {
    return (
      <div 
        className="flex items-center justify-center h-full min-h-[400px] w-full"
        onDragOver={(e) => {
          e.preventDefault();
          setDragOverFolderId('global_empty');
        }}
        onDragLeave={() => setDragOverFolderId(null)}
        onDrop={(e) => {
          e.preventDefault();
          setDragOverFolderId(null);
          // Handled by App.tsx drop zone if global, but we highlight the empty state
        }}
      >
        <div className={`p-6 sm:p-12 text-center border-2 border-dashed rounded-xl max-w-md w-full transition-colors ${dragOverFolderId === 'global_empty' ? 'border-indigo-500 bg-indigo-500/10' : 'border-border-subtle/60 bg-surface-2'}`}>
          <div className="w-16 h-16 rounded-full bg-surface-3/40 flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-zinc-200 mb-2">{t('emptyFolder')}</h2>
          <p className="text-sm text-zinc-300">{t('emptyFolderHint')}</p>
        </div>
      </div>
    );
  }

  const allFolders = nodes.filter(e => e.type === 'folder');
  const allFiles = nodes.filter(e => e.type === 'file');
  const folders = allFolders.slice(0, visibleCount);
  const files = allFiles.slice(0, Math.max(0, visibleCount - folders.length));
  const hasMore = folders.length + files.length < nodes.length;



  const renderContextMenu = (node: VFSNode) => {
    const isRoot = node.id === 'root' || node.name === 'Root';
    return (
      <div className="relative">
        <DropdownMenu.Root
          open={activeMenuNodeId === node.id}
          onOpenChange={(isOpen) => setActiveMenuNodeId(isOpen ? node.id : null)}
        >
          <DropdownMenu.Trigger asChild onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
            <button
              data-testid={`context-menu-${node.name}`}
              aria-label={`${t('details')}: ${node.name}`}
              className="min-w-[44px] min-h-[44px] flex items-center justify-center text-zinc-400 hover:text-zinc-200 hover:bg-surface-3/40 rounded-lg transition-colors focus:ring-2 focus:ring-indigo-500 focus:outline-none"
            >
              <MoreVertical className="w-5 h-5" />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content 
              side="bottom"
              align="end" 
              sideOffset={5}
              collisionPadding={16}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerDownOutside={() => setActiveMenuNodeId(null)}
              className="z-[9999] bg-slate-900 border border-slate-800 shadow-2xl rounded-xl p-1 min-w-[160px]"
            >
              <DropdownMenu.Item 
                onClick={(e) => { e.stopPropagation(); setDownloadConfirmNode(node); }}
                className="w-full text-left px-4 py-2.5 hover:bg-surface-3/40 text-zinc-300 hover:text-indigo-400 transition-colors flex items-center gap-2 cursor-pointer outline-none"
              >
                <Download className="w-4 h-4" /> {t('download')}
              </DropdownMenu.Item>
              <DropdownMenu.Item 
                onClick={(e) => { e.stopPropagation(); setPickerModalNode({ node, type: 'copy' }); }}
                className="w-full text-left px-4 py-2.5 hover:bg-surface-3/40 text-zinc-300 transition-colors flex items-center gap-2 border-t border-border-subtle/40 cursor-pointer outline-none"
              >
                <Copy className="w-4 h-4" /> {t('makeCopy')}
              </DropdownMenu.Item>
              {!isRoot && (
                <>
                  <DropdownMenu.Item 
                    onClick={(e) => { e.stopPropagation(); setPickerModalNode({ node, type: 'move' }); }}
                    className="w-full text-left px-4 py-2.5 hover:bg-surface-3/40 text-zinc-300 transition-colors flex items-center gap-2 cursor-pointer outline-none"
                  >
                    <Folder className="w-4 h-4" /> {t('moveTo')}
                  </DropdownMenu.Item>
                  <DropdownMenu.Item 
                    onClick={(e) => { e.stopPropagation(); setRenameInput(node.name); setRenameNode(node); }}
                    className="w-full text-left px-4 py-2.5 hover:bg-surface-3/40 text-zinc-300 transition-colors flex items-center gap-2 border-t border-border-subtle/40 cursor-pointer outline-none"
                  >
                    <Edit2 className="w-4 h-4" /> {t('rename')}
                  </DropdownMenu.Item>
                </>
              )}
              <DropdownMenu.Item
                onClick={async (e) => {
                  e.stopPropagation();
                  if (shareBusyRef.current) return;
                  shareBusyRef.current = true;
                  try {
                    const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
                    const token = btoa(String.fromCharCode(...tokenBytes))
                      .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
                    const hashBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
                    const tokenHash = [...new Uint8Array(hashBuf)]
                      .map((b) => b.toString(16).padStart(2, '0')).join('');
                    const { data: expiresAt, error } = await supabase.rpc('create_share_link', {
                      p_node_id: node.id, p_token_hash: tokenHash, p_expires_days: 30,
                    });
                    if (error || !expiresAt) throw error || new Error('share failed');
                    const link = window.location.origin + '/share/' + token;
                    try {
                      await navigator.clipboard.writeText(link);
                      setToastMessage(t('publicLinkCopied') + ' ' + t('shareExpiresNote'));
                    } catch {
                      // Clipboard permission denied: show the link
                      // instead of pretending creation failed.
                      setToastMessage(t('shareLinkManual', { link }));
                    }
                  } catch(err) {
                    console.error('Failed to create share link', err);
                    setToastMessage(t('shareLinkFailed'));
                  } finally {
                    shareBusyRef.current = false;
                  }
                  setTimeout(() => setToastMessage(null), 8000);
                }}
                className="w-full text-left px-4 py-2.5 hover:bg-surface-3/40 text-zinc-300 transition-colors flex items-center gap-2 cursor-pointer outline-none"
              >
                <Link className="w-4 h-4" /> {node.isShared ? t('copyPublicLink') : t('shareLink')}
              </DropdownMenu.Item>
              {node.isShared && (
                <DropdownMenu.Item
                  onClick={async (e) => {
                    e.stopPropagation();
                    try {
                      const { error } = await supabase.rpc('revoke_share_links', { p_node_id: node.id });
                      if (error) throw error;
                      setToastMessage(t('shareRevokedAll'));
                    } catch (err) {
                      console.error('Failed to stop sharing', err);
                      setToastMessage(t('stopSharingFailed'));
                    }
                    setTimeout(() => setToastMessage(null), 3000);
                  }}
                  className="w-full text-left px-4 py-2.5 hover:bg-surface-3/40 text-zinc-300 transition-colors flex items-center gap-2 cursor-pointer outline-none"
                >
                  <Link className="w-4 h-4" /> {t('stopSharing')}
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item 
                onClick={(e) => { e.stopPropagation(); setInfoNode(node); }}
                className="w-full text-left px-4 py-2.5 hover:bg-surface-3/40 text-zinc-300 transition-colors flex items-center gap-2 border-t border-border-subtle/40 cursor-pointer outline-none"
              >
                <Info className="w-4 h-4" /> {t('details')}
              </DropdownMenu.Item>
              {!isRoot && (
                <DropdownMenu.Item 
                  onClick={(e) => { e.stopPropagation(); onDeleteNode(node); }}
                  className="w-full text-left px-4 py-2.5 hover:bg-rose-500/10 text-rose-400 transition-colors flex items-center gap-2 border-t border-border-subtle/40 cursor-pointer outline-none"
                >
                  <X className="w-4 h-4" /> {t('delete')}
                </DropdownMenu.Item>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>
    );
  };

  return (
    <>
      <h1 className="sr-only">{t('myDrive')}</h1>
      {isGridView ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 auto-rows-max w-full">
          {folders.map(folder => (
            <div
              key={folder.id}
              onClick={() => onNavigateFolder(folder.id)}
              role="button" tabIndex={0} aria-label={folder.name}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault(); onNavigateFolder(folder.id);
                }
              }}
              className="text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-xl relative w-full min-h-[160px] shrink-0 min-w-0"
              onDragOver={(e) => e.preventDefault()}
              onDragEnter={() => setDragOverFolderId(folder.id)}
              onDragLeave={() => setDragOverFolderId(null)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverFolderId(null);
                const fileId = e.dataTransfer.getData("text/plain");
                if (fileId && onMoveToFolder) {
                  onMoveToFolder(fileId, folder.id);
                }
              }}
            >
              <Card hoverable className={`h-full min-h-[160px] flex flex-col p-4 bg-surface-2 overflow-hidden hover:bg-surface-hover cursor-pointer shadow-sm rounded-xl transition-all ${highlightedNodeId === folder.id ? 'border-2 border-indigo-400 bg-indigo-500/10 scale-[1.02] ring-2 ring-indigo-500 animate-pulse' : dragOverFolderId === folder.id ? 'border-2 border-indigo-500 ' : 'border border-border-subtle/40'}`}>
                <div className="flex justify-between items-start mb-3">
                  <div className="flex items-center justify-center p-2 bg-base/60 rounded-lg border border-border-subtle/40">
                    <Folder className="w-8 h-8 text-zinc-400 fill-zinc-500/20" />
                  </div>
                  {renderContextMenu(folder)}
                </div>
                <div className="font-medium text-zinc-200 text-sm line-clamp-3 mt-auto break-all min-w-0" title={folder.name}>
                  {folder.name}
                </div>
              </Card>
            </div>
          ))}
          
          {files.map(file => {
            const { icon } = getFileIconInfo(file.name);
            return (
              <div
                key={file.id}
                onClick={() => setPreviewNode(file)}
                role="button" tabIndex={0} aria-label={file.name}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault(); setPreviewNode(file);
                  }
                }}
                className="text-left cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded-xl relative w-full min-h-[160px] shrink-0 min-w-0"
                draggable={true}
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", file.id);
                }}
              >
                <Card hoverable className={`h-full min-h-[160px] flex flex-col p-4 bg-surface-2 overflow-hidden hover:bg-surface-hover border cursor-pointer shadow-sm rounded-xl transition-all ${highlightedNodeId === file.id ? 'border-indigo-400 bg-indigo-500/10 scale-[1.02] ring-2 ring-indigo-500 animate-pulse' : 'border-border-subtle/40'}`}>
                  <div className="flex justify-between items-start gap-2 mb-3">
                    <div className="relative flex-1 min-w-0 h-20 overflow-hidden bg-base/60 rounded-lg border border-border-subtle/40">
                      <ImageThumbnail node={file} fallback={icon} />
                      {fileTypeOf(file.name, file.mimeType) === 'video' && (
                        <span aria-hidden="true" className="absolute inset-0 flex items-center justify-center">
                          <span className="grid size-9 place-items-center rounded-full bg-black/55 text-white">
                            <Play className="w-4 h-4 fill-current" />
                          </span>
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      {renderContextMenu(file)}
                    </div>
                  </div>
                  <div className="font-medium text-zinc-200 text-sm line-clamp-3 mb-1 flex items-start gap-1.5 min-w-0" title={file.name}>
                    {encryptionOf(file) && <Lock className="w-3.5 h-3.5 text-indigo-400 shrink-0" aria-label={t('encrypted')} />}
                    <span className="line-clamp-3 break-all min-w-0">{file.name}</span>
                  </div>
                  <div className="text-xs text-zinc-400 mt-auto font-medium">
                    {formatSize(effectiveSize(file))}
                  </div>
                </Card>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="flex flex-col w-full border border-border-subtle/40 rounded-xl overflow-hidden bg-surface-2">
          <div className="grid grid-cols-12 gap-4 p-4 border-b border-border-subtle/40 bg-base/60 text-xs font-semibold text-zinc-400 uppercase tracking-wider">
            <div className="col-span-6 md:col-span-7">{t('name')}</div>
            <div className="col-span-3 md:col-span-2 text-right">{t('size')}</div>
            <div className="col-span-3 md:col-span-2 hidden md:block text-right">{t('modified')}</div>
            <div className="col-span-3 md:col-span-1 flex justify-end"></div>
          </div>
          <div className="divide-y divide-border-subtle/40">
            {folders.map(folder => (
              <div
                key={folder.id}
                onClick={() => onNavigateFolder(folder.id)}
                role="button" tabIndex={0} aria-label={folder.name}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault(); onNavigateFolder(folder.id);
                  }
                }}
                className={`grid grid-cols-12 gap-4 p-4 items-center cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${highlightedNodeId === folder.id ? 'bg-indigo-500/10 ring-2 ring-indigo-500 animate-pulse' : 'hover:bg-surface-hover'}`}
                onDragOver={(e) => e.preventDefault()}
                onDragEnter={() => setDragOverFolderId(folder.id)}
                onDragLeave={() => setDragOverFolderId(null)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverFolderId(null);
                  const fileId = e.dataTransfer.getData("text/plain");
                  if (fileId && onMoveToFolder) {
                    onMoveToFolder(fileId, folder.id);
                  }
                }}
              >
                <div className="col-span-6 md:col-span-7 flex items-center gap-3 overflow-hidden min-w-0">
                  <div className={`flex items-center justify-center p-1.5 rounded-lg shrink-0 ${dragOverFolderId === folder.id ? 'bg-indigo-500/20' : 'bg-base/60 border border-border-subtle/40'}`}>
                    <Folder className={`w-5 h-5 ${dragOverFolderId === folder.id ? 'text-indigo-400' : 'text-zinc-400 fill-zinc-500/20'}`} />
                  </div>
                  <span className="font-medium text-zinc-200 truncate text-sm min-w-0" title={folder.name}>{folder.name}</span>
                </div>
                <div className="col-span-3 md:col-span-2 text-right text-xs text-zinc-400 font-medium">{folder.size ? formatSize(folder.size) : '--'}</div>
                <div className="col-span-3 md:col-span-2 hidden md:block text-right text-xs text-zinc-400 font-medium">{folder.modifiedAt ? formatDateShort(folder.modifiedAt) : '--'}</div>
                <div className="col-span-3 md:col-span-1 flex justify-end shrink-0 relative">{renderContextMenu(folder)}</div>
              </div>
            ))}
            
            {files.map(file => {
              const { icon } = getFileIconInfo(file.name);
              return (
                <div
                  key={file.id}
                  onClick={() => setPreviewNode(file)}
                  role="button" tabIndex={0} aria-label={file.name}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault(); setPreviewNode(file);
                    }
                  }}
                  className={`grid grid-cols-12 gap-4 p-4 items-center cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 ${highlightedNodeId === file.id ? 'bg-indigo-500/10 ring-2 ring-indigo-500 animate-pulse' : 'hover:bg-surface-hover'}`}
                  draggable={true}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/plain", file.id);
                  }}
                >
                  <div className="col-span-6 md:col-span-7 flex items-center gap-3 overflow-hidden min-w-0">
                    <div className="flex items-center justify-center p-1.5 bg-base/60 border border-border-subtle/40 rounded-lg shrink-0">
                      {icon && <span className="[&>svg]:w-5 [&>svg]:h-5">{icon}</span>}
                    </div>
                    <span className="font-medium text-zinc-200 truncate text-sm min-w-0" title={file.name}>{file.name}</span>
                  </div>
                  <div className="col-span-3 md:col-span-2 text-right text-xs text-zinc-400 font-medium">{formatSize(effectiveSize(file))}</div>
                  <div className="col-span-3 md:col-span-2 hidden md:block text-right text-xs text-zinc-400 font-medium">{file.modifiedAt ? formatDateShort(file.modifiedAt) : '--'}</div>
                  <div className="col-span-3 md:col-span-1 flex justify-end shrink-0 relative">{renderContextMenu(file)}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {hasMore && (
        <div className="flex justify-center pt-2">
          <button
            onClick={() => setVisibleCount(c => c + PAGE_SIZE)}
            className="px-5 py-2.5 min-h-[44px] rounded-full bg-surface-2 border border-border-subtle/60 text-sm font-medium text-zinc-200 hover:bg-surface-hover transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500"
          >
            {t('showMore')} ({folders.length + files.length}/{nodes.length})
          </button>
        </div>
      )}

      {previewNode && (
        <Suspense fallback={null}>
        <FilePreview
          node={previewNode}
          siblings={allFiles}
          onClose={() => setPreviewNode(null)}
          onNavigate={(n) => setPreviewNode(n)}
          onDownload={(n) => { setPreviewNode(null); onDownloadFile(n); }}
        />
        </Suspense>
      )}

      {/* Download Confirmation Interceptor */}
      {downloadConfirmNode && (
        <div ref={downloadTrapRef} role="dialog" aria-modal="true" aria-label={t('downloadFile')} className="fixed inset-0 z-[60] bg-base/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface-2 rounded-2xl w-full max-w-md shadow-2xl p-6 relative flex flex-col animate-[scaleIn_0.2s_ease-out] ring-1 ring-overlay/5 border border-border-subtle/40">
            <div className="text-center mb-6">
              <div className="w-16 h-16 bg-indigo-500/10 text-indigo-400 rounded-full flex items-center justify-center mx-auto mb-4">
                <svg className="w-8 h-8" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                </svg>
              </div>
              <h3 className="text-xl font-bold text-zinc-100 mb-2">{t('downloadFile')}</h3>
              <p className="text-sm text-zinc-300 break-all">
                {t('downloadQuestion', { name: downloadConfirmNode.name })}
                <span className="block text-zinc-400 mt-1">{formatSize(downloadConfirmNode.size || 0)}</span>
              </p>
            </div>
            
            <div className="flex gap-3 w-full mt-2">
              <button
                onClick={() => setDownloadConfirmNode(null)}
                className="flex-1 px-4 py-2.5 min-h-[44px] rounded-lg font-medium text-zinc-300 bg-surface-3/40 hover:bg-surface-3/60 transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {t('cancel')}
              </button>
              <button
                onClick={() => {
                  onDownloadFile(downloadConfirmNode);
                  setDownloadConfirmNode(null);
                  setPreviewNode(null);
                }}
                className="flex-1 px-4 py-2.5 min-h-[44px] rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm hover:shadow transition-all focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {t('proceed')}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Details panel */}
      {infoNode && (
        <>
          <div className="fixed inset-0 z-[60] bg-base/40 backdrop-blur-sm transition-opacity" onClick={() => setInfoNode(null)}></div>
          <div ref={infoTrapRef} role="dialog" aria-modal="true" aria-label={t('details')} className="fixed inset-y-0 right-0 z-[70] w-full max-w-sm bg-surface-2 shadow-2xl border-l border-border-subtle/40 transform transition-transform duration-200 ease-in-out translate-x-0 flex flex-col">
            <div className="p-4 border-b border-border-subtle/40 flex items-center justify-between">
              <h3 className="font-medium text-zinc-100 text-lg">{t('details')}</h3>
              <button onClick={() => setInfoNode(null)} aria-label={t('closeDetails')} className="min-w-[44px] min-h-[44px] flex items-center justify-center text-zinc-400 hover:bg-surface-3/40 rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-indigo-500">
                <X className="w-5 h-5" />
              </button>
            </div>
            
            <div className="p-0 flex-1 overflow-y-auto">
              <div className="flex flex-col items-center justify-center p-8 bg-base/40 border-b border-border-subtle/40">
                <div className="w-16 h-16 flex items-center justify-center mb-4">
                  {getFileIconInfo(infoNode.name).icon}
                </div>
                <h4 className="font-medium text-zinc-200 text-center break-all w-full">{infoNode.name}</h4>
              </div>

              <div className="p-6 space-y-5">
                <h5 className="font-medium text-zinc-200 mb-2">{t('details')}</h5>
                
                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('type')}</label>
                  <div className="text-sm text-zinc-300 break-all">{infoNode.type === 'folder' ? t('folder') : (infoNode.mimeType || t('file'))}</div>
                </div>

                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('size')}</label>
                  <div className="text-sm text-zinc-300">{infoNode.size ? formatSize(infoNode.size) : '—'}</div>
                </div>

                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('location')}</label>
                  <div className="text-sm text-zinc-300 break-all">{infoNode.path.replace(`/${infoNode.name}`, '') || t('myDrive')}</div>
                </div>

                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('owner')}</label>
                  <div className="text-sm text-zinc-300">{t('me')}</div>
                </div>

                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('created')}</label>
                  <div className="text-sm text-zinc-300">
                    {formatDateShort(infoNode.createdAt)}
                  </div>
                </div>
                
                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('modified')}</label>
                  <div className="text-sm text-zinc-300">
                    {formatDateShort(infoNode.modifiedAt)}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Rename Modal */}
      {renameNode && (
        <div ref={renameTrapRef} role="dialog" aria-modal="true" aria-label={t('rename')} className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900/90 rounded-2xl w-full max-w-sm shadow-2xl p-6 relative flex flex-col animate-[scaleIn_0.2s_ease-out] border border-slate-800 text-slate-100 backdrop-blur-xl">
            <h3 className="text-lg font-bold text-slate-100 mb-4">{t('rename')}</h3>
            <label htmlFor="rename-input" className="sr-only">{t('name')}</label>
            <input 
              id="rename-input"
              type="text" 
              value={renameInput} maxLength={NODE_NAME_MAX}
              onChange={(e) => setRenameInput(e.target.value)}
              aria-label={t('name')}
              className="w-full px-3.5 py-2.5 bg-slate-800/80 border border-slate-700 rounded-lg text-slate-100 placeholder-slate-400 focus:ring-2 focus:ring-indigo-500 focus:outline-none transition-all mb-6 font-medium"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter' && cleanNodeName(renameInput)) {
                  onRenameNode(renameNode, cleanNodeName(renameInput));
                  setRenameNode(null);
                }
              }}
            />
            <div className="flex gap-3 w-full">
              <button
                type="button"
                onClick={() => setRenameNode(null)}
                className="flex-1 px-4 py-2.5 min-h-[44px] text-sm font-medium text-slate-300 hover:text-zinc-100 hover:bg-slate-800 rounded-lg transition-all focus:ring-2 focus:ring-slate-600 focus:outline-none"
              >
                {t('cancel')}
              </button>
              <button
                type="button" disabled={!cleanNodeName(renameInput)}
                onClick={() => {
                  onRenameNode(renameNode, cleanNodeName(renameInput));
                  setRenameNode(null);
                }}
                className="flex-1 px-4 py-2.5 min-h-[44px] text-sm font-medium bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white rounded-lg transition-all shadow-md focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              >
                {t('save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toastMessage && (
        <div role="status" className="fixed left-4 right-4 bottom-24 md:left-6 md:right-auto md:bottom-6 md:max-w-sm z-[100] bg-surface-2 border border-border-subtle text-zinc-100 px-4 py-3 rounded-xl shadow-lg flex items-start gap-3 animate-[slideUp_0.3s_ease-out]">
          <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0 mt-1.5"></span>
          <span className="text-sm font-medium break-all min-w-0">{toastMessage}</span>
        </div>
      )}

      {/* Directory Picker Modal */}
      {pickerModalNode && (
      <Suspense fallback={null}>
      <DirectoryPickerModal 
        isOpen={pickerModalNode !== null}
        onClose={() => setPickerModalNode(null)}
        title={pickerModalNode?.type === 'copy' ? t('copyTo') : t('moveToTitle')}
        onConfirm={(targetFolderId) => {
          if (pickerModalNode) {
            if (pickerModalNode.type === 'copy') {
              onCopyNode(pickerModalNode.node, targetFolderId || 'root');
            } else {
              onMoveNode(pickerModalNode.node, targetFolderId || 'root');
            }
          }
        }}
      />
      </Suspense>
      )}
    </>
  );
}
