import { useState, useEffect, useRef } from 'react';
import { VFSNode } from '../../types';
import { Card } from '../ui/Card';
import { ImageIcon, VideoIcon, FileAudio, FileText, FileArchive, Folder, File, Download, Copy, Edit2, Link, Info, X, AlertTriangle, MoreVertical, RefreshCw, Loader2 } from 'lucide-react';
import { DirectoryPickerModal } from './DirectoryPickerModal';
import { supabase } from '../../lib/services/supabaseClient';
import { Skeleton } from '../ui/Skeleton';
import * as DropdownMenu from '@radix-ui/react-dropdown-menu';
import { usePreferences } from '../../lib/preferences';
import { PREVIEW_MAX_BYTES } from '../../lib/services/download.service';

const TEXT_EXTS = ['txt', 'md', 'csv', 'json', 'log'];
const isPreviewableFile = (filename: string, mimeType?: string) => {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const imageExts = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg'];
  const videoExts = ['mp4', 'webm', 'ogg', 'mkv', 'avi', 'mov'];
  return [...imageExts, ...videoExts, 'pdf', ...TEXT_EXTS].includes(ext);
};
const isTextFile = (filename: string) =>
  TEXT_EXTS.includes(filename.split('.').pop()?.toLowerCase() || '');

const getFileIconInfo = (filename: string) => {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp'].includes(ext)) {
    return { icon: <ImageIcon className="w-8 h-8 text-emerald-500" />, borderColor: 'border-emerald-200' };
  }
  if (['mp4', 'webm', 'ogg', 'mkv', 'avi', 'mov'].includes(ext)) {
    return { icon: <VideoIcon className="w-8 h-8 text-cyan-500" />, borderColor: 'border-cyan-200' };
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
  onFetchPreviewUrl: (node: VFSNode) => Promise<string>;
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
  onFetchPreviewUrl,
  isGridView = true,
  highlightedNodeId = null,
  initialPreviewNodeId = null
}: FileExplorerProps) {
  const { t, formatSize, formatDateShort } = usePreferences();
  const safeNodes = nodes || [];

  const [menuAlignment, setMenuAlignment] = useState<'top' | 'bottom'>('bottom');
  const [activeMenuNodeId, setActiveMenuNodeId] = useState<string | null>(null);
  const [dragOverFolderId, setDragOverFolderId] = useState<string | null>(null);
  const [previewNode, setPreviewNode] = useState<VFSNode | null>(null);
  const [infoNode, setInfoNode] = useState<VFSNode | null>(null);
  const [downloadConfirmNode, setDownloadConfirmNode] = useState<VFSNode | null>(null);
  const [renameNode, setRenameNode] = useState<VFSNode | null>(null);
  const [renameInput, setRenameInput] = useState('');
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [pickerModalNode, setPickerModalNode] = useState<{ node: VFSNode, type: 'copy' | 'move' } | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [isFetchingPreview, setIsFetchingPreview] = useState(false);
  const [previewError, setPreviewError] = useState(false);
  const [archiveFiles, setArchiveFiles] = useState<string[]>([]);
  const [shareNode, setShareNode] = useState<VFSNode | null>(null);

  useEffect(() => {
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPreviewNode(null);
        setDownloadConfirmNode(null);
        setInfoNode(null);
        setRenameNode(null);
        setShareNode(null);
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



  useEffect(() => {
    if (!previewNode) {
      if (previewUrl) {
        URL.revokeObjectURL(previewUrl);
        setPreviewUrl(null);
      }
      setArchiveFiles([]);
      return;
    }

    let isMounted = true;
    const timeoutId: any = null;

    if (!isPreviewableFile(previewNode.name, previewNode.mimeType)) {
      setIsFetchingPreview(false);
      setPreviewError(false);
      setArchiveFiles([]);
      return;
    }
    if (!isTextFile(previewNode.name) && (previewNode.size || 0) > PREVIEW_MAX_BYTES) {
      setIsFetchingPreview(false);
      setPreviewError(false);
      setArchiveFiles([]);
      return;
    }

    setIsFetchingPreview(true);
    setPreviewError(false);
    setArchiveFiles([]);

    Promise.resolve(onFetchPreviewUrl(previewNode))
      .then(async (url) => {
        if (timeoutId) clearTimeout(timeoutId);

        if (!isMounted) {
          if (url && url.startsWith('blob:')) URL.revokeObjectURL(url);
          return;
        }

        setPreviewUrl(url);
        setIsFetchingPreview(false);
      })
      .catch((err) => {
        if (timeoutId) clearTimeout(timeoutId);
        console.error('Preview fetch failed', err);
        if (isMounted) {
          setIsFetchingPreview(false);
          setPreviewError(true);
        }
        window.dispatchEvent(new CustomEvent('preview-timeout'));
      });

    return () => {
      isMounted = false;
      if (timeoutId) clearTimeout(timeoutId);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewNode?.id, previewNode]);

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
        <div className={`p-12 text-center border-2 border-dashed rounded-xl max-w-md w-full transition-colors ${dragOverFolderId === 'global_empty' ? 'border-indigo-500 bg-indigo-500/10' : 'border-border-subtle/60 bg-surface-2'}`}>
          <div className="w-16 h-16 rounded-full bg-surface-3/40 flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-zinc-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-zinc-200 mb-2">{t('emptyFolder')}</h2>
          <p className="text-sm text-zinc-400">{t('emptyFolderHint')}</p>
        </div>
      </div>
    );
  }

  const folders = nodes.filter(e => e.type === 'folder');
  const files = nodes.filter(e => e.type === 'file');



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
                  try {
                    const { error } = await supabase.from('vfs_nodes').update({ is_shared: true }).eq('id', node.id);
                    if (error) throw error;
                    const link = window.location.origin + '/share/' + btoa(node.id);
                    await navigator.clipboard.writeText(link);
                    setToastMessage(t('publicLinkCopied'));
                  } catch(err) {
                    console.error('Failed to create share link', err);
                    setToastMessage(t('shareLinkFailed'));
                  }
                  setTimeout(() => setToastMessage(null), 3000);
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
                      const { error } = await supabase.from('vfs_nodes').update({ is_shared: false }).eq('id', node.id);
                      if (error) throw error;
                      setToastMessage(t('sharingStopped'));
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
              className="text-left cursor-pointer focus:outline-none relative w-full h-[160px] shrink-0"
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
              <Card hoverable className={`h-full flex flex-col p-4 bg-surface-2 hover:bg-surface-hover cursor-pointer shadow-sm rounded-xl transition-all ${highlightedNodeId === folder.id ? 'border-2 border-indigo-400 bg-indigo-500/10 scale-[1.02] ring-2 ring-indigo-500 animate-pulse' : dragOverFolderId === folder.id ? 'border-2 border-indigo-500 ' : 'border border-border-subtle/40'}`}>
                <div className="flex justify-between items-start mb-3">
                  <div className="flex items-center justify-center p-2 bg-base/60 rounded-lg border border-border-subtle/40">
                    <Folder className="w-8 h-8 text-zinc-400 fill-zinc-500/20" />
                  </div>
                  {renderContextMenu(folder)}
                </div>
                <div className="font-medium text-zinc-200 text-sm line-clamp-2 mt-auto" title={folder.name}>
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
                className="text-left cursor-pointer focus:outline-none relative w-full h-[160px] shrink-0"
                draggable={true}
                onDragStart={(e) => {
                  e.dataTransfer.setData("text/plain", file.id);
                }}
              >
                <Card hoverable className={`h-full flex flex-col p-4 bg-surface-2 hover:bg-surface-hover border cursor-pointer shadow-sm rounded-xl transition-all ${highlightedNodeId === file.id ? 'border-indigo-400 bg-indigo-500/10 scale-[1.02] ring-2 ring-indigo-500 animate-pulse' : 'border-border-subtle/40'}`}>
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex items-center justify-center p-2 bg-base/60 rounded-lg border border-border-subtle/40">
                      {icon}
                    </div>
                    <div className="flex items-center gap-2">
                      {renderContextMenu(file)}
                    </div>
                  </div>
                  <div className="font-medium text-zinc-200 text-sm line-clamp-2 mb-1" title={file.name}>
                    {file.name}
                  </div>
                  <div className="text-xs text-zinc-400 mt-auto font-medium">
                    {formatSize(file.size || 0)}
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
                className={`grid grid-cols-12 gap-4 p-4 items-center cursor-pointer transition-colors ${highlightedNodeId === folder.id ? 'bg-indigo-500/10 ring-2 ring-indigo-500 animate-pulse' : 'hover:bg-surface-hover'}`}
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
                <div className="col-span-6 md:col-span-7 flex items-center gap-3 overflow-hidden">
                  <div className={`flex items-center justify-center p-1.5 rounded-lg shrink-0 ${dragOverFolderId === folder.id ? 'bg-indigo-500/20' : 'bg-base/60 border border-border-subtle/40'}`}>
                    <Folder className={`w-5 h-5 ${dragOverFolderId === folder.id ? 'text-indigo-400' : 'text-zinc-400 fill-zinc-500/20'}`} />
                  </div>
                  <span className="font-medium text-zinc-200 truncate text-sm" title={folder.name}>{folder.name}</span>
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
                  className={`grid grid-cols-12 gap-4 p-4 items-center cursor-pointer transition-colors ${highlightedNodeId === file.id ? 'bg-indigo-500/10 ring-2 ring-indigo-500 animate-pulse' : 'hover:bg-surface-hover'}`}
                  draggable={true}
                  onDragStart={(e) => {
                    e.dataTransfer.setData("text/plain", file.id);
                  }}
                >
                  <div className="col-span-6 md:col-span-7 flex items-center gap-3 overflow-hidden">
                    <div className="flex items-center justify-center p-1.5 bg-base/60 border border-border-subtle/40 rounded-lg shrink-0">
                      {icon && <span className="[&>svg]:w-5 [&>svg]:h-5">{icon}</span>}
                    </div>
                    <span className="font-medium text-zinc-200 truncate text-sm" title={file.name}>{file.name}</span>
                  </div>
                  <div className="col-span-3 md:col-span-2 text-right text-xs text-zinc-400 font-medium">{formatSize(file.size || 0)}</div>
                  <div className="col-span-3 md:col-span-2 hidden md:block text-right text-xs text-zinc-400 font-medium">{file.modifiedAt ? formatDateShort(file.modifiedAt) : '--'}</div>
                  <div className="col-span-3 md:col-span-1 flex justify-end shrink-0 relative">{renderContextMenu(file)}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Preview modal */}
      {previewNode && (
        <div className="fixed inset-0 z-50 bg-base/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-surface-2 rounded-2xl w-full max-w-4xl shadow-2xl p-6 relative flex flex-col animate-[scaleIn_0.2s_ease-out] max-h-[90vh] ring-1 ring-overlay/5 border border-border-subtle/40">
            {/* Header & Toolbar */}
            <div className="flex justify-between items-center mb-6 pb-4 border-b border-border-subtle/40 shrink-0">
              <div className="flex items-center gap-3 overflow-hidden">
                <span className="text-3xl shrink-0"></span>
                <div className="truncate">
                  <h3 data-testid="file-name" className="text-xl font-bold text-zinc-100 truncate">{previewNode.name}</h3>
                  <p className="text-sm text-zinc-400">{formatSize(previewNode.size || 0)}</p>
                </div>
              </div>
              <div className="flex items-center gap-3 shrink-0 ml-4">
                <button
                  onClick={() => setDownloadConfirmNode(previewNode)}
                  className="bg-indigo-600 hover:bg-indigo-700 text-white px-4 py-2 rounded-lg font-medium shadow-sm transition-colors flex items-center gap-2 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  {t('download')}
                </button>
                <button
                  onClick={() => setPreviewNode(null)}
                  className="text-zinc-400 hover:text-zinc-200 p-2 rounded-full hover:bg-surface-3/40 transition-colors focus:outline-none"
                >
                  <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>

            {/* Content Section */}
            <div className="flex-1 overflow-y-auto bg-base/40 rounded-xl border border-border-subtle/40 flex flex-col relative min-h-[400px]">
              {!isPreviewableFile(previewNode.name, previewNode.mimeType) || (!isTextFile(previewNode.name) && (previewNode.size || 0) > PREVIEW_MAX_BYTES) ? (
                <div className="m-auto text-center p-8 flex flex-col items-center justify-center max-w-lg">
                  <div className="w-20 h-20 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 rounded-2xl flex items-center justify-center mb-5 shadow-lg shadow-indigo-500/5">
                    <File className="w-10 h-10 text-indigo-400" />
                  </div>
                  <h4 className="text-xl font-bold text-slate-100 mb-2">{t('previewUnavailable')}</h4>
                  <p className="text-sm text-slate-400 max-w-md mx-auto mb-6 leading-relaxed">
                    {(previewNode.size || 0) > PREVIEW_MAX_BYTES && isPreviewableFile(previewNode.name, previewNode.mimeType)
                      ? t('previewTooLarge', { size: formatSize(previewNode.size || 0), limit: formatSize(PREVIEW_MAX_BYTES) })
                      : t('previewTypes', { limit: formatSize(PREVIEW_MAX_BYTES) })}
                  </p>
                  <button
                    onClick={() => setDownloadConfirmNode(previewNode)}
                    className="bg-indigo-600 hover:bg-indigo-500 text-white px-8 py-3 rounded-xl font-semibold shadow-md transition-all flex items-center justify-center gap-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    <Download className="w-4 h-4" /> {t('downloadFile')}
                  </button>
                </div>
              ) : isFetchingPreview ? (
                <div className="w-full h-full min-h-[400px] flex flex-col items-center justify-center p-8 relative overflow-hidden bg-slate-900/80 border border-slate-800 rounded-xl">
                  {/* Glassmorphic Pulse Background */}
                  <div className="absolute inset-0 bg-slate-800/60 animate-pulse rounded-xl" />
                  
                  {/* Status Pill */}
                  <div className="relative z-10 flex items-center gap-3 bg-slate-950/80 border border-slate-800 px-5 py-3 rounded-full backdrop-blur-md shadow-2xl">
                    <RefreshCw className="w-5 h-5 text-indigo-400 animate-spin" />
                    <span className="text-sm font-medium text-slate-200 tracking-wide">
                      {t('loadingPreview')}
                    </span>
                  </div>
                </div>
              ) : previewError ? (
                <div className="m-auto text-center p-8 flex flex-col items-center justify-center max-w-lg">
                  <div className="w-20 h-20 bg-rose-500/10 text-rose-400 border border-rose-500/20 rounded-2xl flex items-center justify-center mb-5 shadow-lg shadow-rose-500/5">
                    <AlertTriangle className="w-10 h-10 text-rose-400" />
                  </div>
                  <h4 className="text-xl font-bold text-slate-100 mb-2">{t('previewFailed')}</h4>
                  <p className="text-sm text-slate-400 max-w-md mx-auto mb-6 leading-relaxed">
                    {t('previewFailedHint')}
                  </p>
                  <div className="flex items-center justify-center gap-3 w-full max-w-xs">
                    <button
                      onClick={() => setDownloadConfirmNode(previewNode)}
                      className="flex-1 bg-indigo-600 hover:bg-indigo-500 text-white px-5 py-2.5 rounded-xl font-semibold shadow-md transition-all flex items-center justify-center gap-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    >
                      <Download className="w-4 h-4" /> {t('download')}
                    </button>
                    <button
                      onClick={() => {
                        setIsFetchingPreview(true);
                        setPreviewError(false);
                        setPreviewNode({ ...previewNode });
                      }}
                      className="flex-1 bg-slate-800 hover:bg-slate-700 text-slate-200 px-5 py-2.5 rounded-xl font-semibold border border-slate-700 transition-all flex items-center justify-center gap-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-600"
                    >
                      <RefreshCw className="w-4 h-4" /> {t('retry')}
                    </button>
                  </div>
                </div>
              ) : previewUrl ? (
                (() => {
                  const ext = previewNode.name.split('.').pop()?.toLowerCase() || '';
                  const isImage = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext);
                  const isVideo = ['mp4', 'webm', 'mov', 'mkv', 'avi', 'ogg'].includes(ext);
                  const isPdf = ext === 'pdf';

                  if (isImage) {
                    return (
                      <div className="w-full h-full p-4 flex items-center justify-center bg-slate-950 rounded-xl overflow-hidden min-h-[400px]">
                        <img 
                          src={previewUrl} 
                          alt={previewNode.name} 
                          loading="lazy" 
                          className="max-h-[75vh] w-auto object-contain mx-auto rounded-lg shadow-xl" 
                          onError={() => setPreviewError(true)} 
                        />
                      </div>
                    );
                  }
                  
                  if (isVideo) {
                    return (
                      <div className="w-full h-full p-4 flex items-center justify-center bg-black rounded-xl overflow-hidden min-h-[400px]">
                        <video 
                          src={previewUrl} 
                          controls 
                          autoPlay 
                          className="max-h-[75vh] w-full rounded-lg shadow-xl" 
                          onError={() => setPreviewError(true)} 
                        />
                      </div>
                    );
                  }

                  if (isTextFile(previewNode.name)) {
                    return (
                      <div className="w-full h-full p-2 bg-surface-2 rounded-xl overflow-hidden min-h-[400px]">
                        <iframe src={previewUrl} className="w-full h-[75vh] rounded-lg border-0 bg-surface-2" title={previewNode.name} />
                      </div>
                    );
                  }

                  if (isPdf) {
                    return (
                      <div className="w-full h-full p-2 flex items-center justify-center bg-slate-950 rounded-xl overflow-hidden min-h-[400px]">
                        <iframe 
                          src={`${previewUrl}#toolbar=0`} 
                          className="w-full h-[75vh] rounded-lg border-0 bg-slate-950" 
                          title={previewNode.name}
                          onError={() => setPreviewError(true)}
                        />
                      </div>
                    );
                  }

                  return (
                    <div className="m-auto text-center p-8 flex flex-col items-center justify-center max-w-lg">
                      <div className="w-20 h-20 bg-indigo-500/10 text-indigo-400 border border-indigo-500/20 rounded-2xl flex items-center justify-center mb-5 shadow-lg shadow-indigo-500/5">
                        <File className="w-10 h-10 text-indigo-400" />
                      </div>
                      <h4 className="text-xl font-bold text-slate-100 mb-2">{t('previewUnavailable')}</h4>
                      <p className="text-sm text-slate-400 max-w-md mx-auto mb-6 leading-relaxed">
                        {t('previewTypes', { limit: formatSize(PREVIEW_MAX_BYTES) })}
                      </p>
                      <button
                        onClick={() => setDownloadConfirmNode(previewNode)}
                        className="bg-indigo-600 hover:bg-indigo-500 text-white px-8 py-3 rounded-xl font-semibold shadow-md transition-all flex items-center justify-center gap-2 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      >
                        <Download className="w-4 h-4" /> {t('downloadFile')}
                      </button>
                    </div>
                  );
                })()
              ) : null}
            </div>
          </div>
        </div>
      )}
      
      {/* Download Confirmation Interceptor */}
      {downloadConfirmNode && (
        <div className="fixed inset-0 z-[60] bg-base/60 backdrop-blur-sm flex items-center justify-center p-4">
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
                className="flex-1 px-4 py-2.5 rounded-lg font-medium text-zinc-300 bg-surface-3/40 hover:bg-surface-3/60 transition-colors"
              >
                {t('cancel')}
              </button>
              <button
                onClick={() => {
                  onDownloadFile(downloadConfirmNode);
                  setDownloadConfirmNode(null);
                  setPreviewNode(null);
                }}
                className="flex-1 px-4 py-2.5 rounded-lg font-medium text-white bg-indigo-600 hover:bg-indigo-700 shadow-sm hover:shadow transition-all"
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
          <div className="fixed inset-y-0 right-0 z-[70] w-full max-w-sm bg-surface-2 shadow-2xl border-l border-border-subtle/40 transform transition-transform duration-200 ease-in-out translate-x-0 flex flex-col">
            <div className="p-4 border-b border-border-subtle/40 flex items-center justify-between">
              <h3 className="font-medium text-zinc-100 text-lg">{t('details')}</h3>
              <button onClick={() => setInfoNode(null)} className="p-2 text-zinc-400 hover:bg-surface-3/40 rounded-full transition-colors">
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
                  <div className="text-sm text-zinc-300">{infoNode.type === 'folder' ? t('folder') : (infoNode.mimeType || t('file'))}</div>
                </div>

                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('size')}</label>
                  <div className="text-sm text-zinc-300">{infoNode.size ? formatSize(infoNode.size) : '—'}</div>
                </div>

                <div>
                  <label className="text-xs text-zinc-400 block mb-0.5">{t('location')}</label>
                  <div className="text-sm text-zinc-300">{infoNode.path.replace(`/${infoNode.name}`, '') || t('myDrive')}</div>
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
        <div className="fixed inset-0 z-[60] bg-slate-950/60 backdrop-blur-md flex items-center justify-center p-4">
          <div className="bg-slate-900/90 rounded-2xl w-full max-w-sm shadow-2xl p-6 relative flex flex-col animate-[scaleIn_0.2s_ease-out] border border-slate-800 text-slate-100 backdrop-blur-xl">
            <h3 className="text-lg font-bold text-slate-100 mb-4">{t('rename')}</h3>
            <label htmlFor="rename-input" className="sr-only">{t('name')}</label>
            <input 
              id="rename-input"
              type="text" 
              value={renameInput}
              onChange={(e) => setRenameInput(e.target.value)}
              aria-label={t('name')}
              className="w-full px-3.5 py-2.5 bg-slate-800/80 border border-slate-700 rounded-lg text-slate-100 placeholder-slate-400 focus:ring-2 focus:ring-indigo-500 focus:outline-none transition-all mb-6 font-medium"
              autoFocus
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  onRenameNode(renameNode, renameInput);
                  setRenameNode(null);
                }
              }}
            />
            <div className="flex justify-end gap-3 w-full">
              <button
                type="button"
                onClick={() => setRenameNode(null)}
                className="px-4 py-2 text-sm font-medium text-slate-300 hover:text-white hover:bg-slate-800 rounded-lg transition-all focus:ring-2 focus:ring-slate-600 focus:outline-none"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                onClick={() => {
                  onRenameNode(renameNode, renameInput);
                  setRenameNode(null);
                }}
                className="px-4 py-2 text-sm font-medium bg-indigo-600 hover:bg-indigo-500 text-white rounded-lg transition-all shadow-md focus:ring-2 focus:ring-indigo-500 focus:outline-none"
              >
                {t('save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Toast Notification */}
      {toastMessage && (
        <div className="fixed bottom-6 left-6 z-[70] bg-slate-800 text-white px-4 py-3 rounded-lg shadow-lg flex items-center gap-3 animate-[slideUp_0.3s_ease-out]">
          <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
          <span className="text-sm font-medium">{toastMessage}</span>
        </div>
      )}

      {/* Directory Picker Modal */}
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
    </>
  );
}
