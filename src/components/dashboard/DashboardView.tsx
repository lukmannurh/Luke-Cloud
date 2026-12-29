import { useState, useEffect } from 'react';
import type { VFSNode } from '../../types';
import { usePreferences } from '../../lib/preferences';
import { TransferTask } from './StorageNodes';
import { FolderPlus, Share2, Upload, Folder } from 'lucide-react';
import { calculateStorageBreakdown } from '../../lib/file-categories';

interface DashboardViewProps {
  activeTransfers?: TransferTask[];
  vfsNodes?: VFSNode[];
  onUploadClick?: () => void;
  onUploadFolderClick?: () => void;
  onNewFolderClick?: () => void;
  onSharedLinksClick?: () => void;
  onNavigateToFile?: (parentId: string, fileId: string) => void;
}

export function DashboardView({ 
  activeTransfers = [], 
  vfsNodes = [], 
  onUploadClick = () => {}, 
  onUploadFolderClick = () => {}, 
  onNewFolderClick = () => {}, 
  onSharedLinksClick = () => {}, 
  onNavigateToFile = () => {} 
}: DashboardViewProps) {
  const { t, formatSize, formatDateShort } = usePreferences();
  const safeNodes = Array.isArray(vfsNodes) ? vfsNodes : [];
  const [localNodes, setLocalNodes] = useState<VFSNode[]>(safeNodes);

  useEffect(() => {
    setLocalNodes(Array.isArray(vfsNodes) ? vfsNodes : []);
  }, [vfsNodes]);


  const categories = calculateStorageBreakdown(localNodes);
  const totalBytes = categories.total;

  const getPct = (val: number) => totalBytes > 0 ? (val / totalBytes) * 100 : 0;
  
  // Sort for recent activity
  const recentFiles = [...(localNodes || [])]
    .filter(n => n && n.type === 'file')
    .sort((a, b) => new Date(b.modifiedAt || b.createdAt || 0).getTime() - new Date(a.modifiedAt || a.createdAt || 0).getTime())
    .slice(0, 4);

  return (
    <div className="flex flex-col gap-6 w-full animate-[fadeIn_0.4s_ease-out]">
      <h1 className="sr-only">{t('dashboard')}</h1>

      {/* Hero greeting */}
      <header>
        <h2 className="text-3xl md:text-4xl font-semibold text-zinc-100 leading-none tracking-tight" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>
          {t('dashboard')}
        </h2>
      </header>

      {/* Bento grid */}
      <div className="grid grid-cols-12 gap-4 md:gap-6 auto-rows-[1fr]">

        {/* Storage Overview — large card */}
        <div className="col-span-12 lg:col-span-8 rounded-3xl bg-surface-2/30 ring-1 ring-overlay/5 border border-border-subtle/30 p-6 md:p-8 flex flex-col h-full">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-400 mb-1">{t('storageUsed')}</p>
              <p className="text-3xl md:text-4xl font-semibold text-zinc-100" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>
                {formatSize(totalBytes)}{' '}
                
              </p>
            </div>
          </div>

          <div className="mt-auto pt-10 space-y-5">
            {/* Multi-segment progress bar */}
            <div className="flex h-3 gap-0.5 overflow-hidden rounded-full">
              {totalBytes === 0 ? (
                <div className="w-full bg-surface-3/60" />
              ) : (
                <>
                  <div style={{ width: `${getPct(categories.images)}%` }} className="transition-all duration-700 bg-indigo-500" />
                  <div style={{ width: `${getPct(categories.videos)}%` }} className="transition-all duration-700 bg-sky-400/80" />
                  <div style={{ width: `${getPct(categories.documents)}%` }} className="transition-all duration-700 bg-emerald-400/80" />
                  <div style={{ width: `${getPct(categories.other)}%` }} className="transition-all duration-700 bg-rose-400/70" />
                  <div className="bg-surface-3/60 flex-1" />
                </>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 w-full mt-4">
              {[
                { label: t('images'), size: categories.images, color: 'bg-indigo-500' },
                { label: t('videos'), size: categories.videos, color: 'bg-sky-400/80' },
                { label: t('documents'), size: categories.documents, color: 'bg-emerald-400/80' },
                { label: t('other'), size: categories.other, color: 'bg-rose-400/70' },
              ].map(({ label, size, color }) => (
                <div key={label} className="flex flex-col gap-1 p-2.5 bg-base/50 rounded-xl border border-border-subtle/40 whitespace-nowrap">
                  <div className="flex items-center gap-1.5 text-xs text-zinc-400 font-medium">
                    <span className={`shrink-0 w-2 h-2 rounded-full ${color}`} />
                    {label}
                  </div>
                  <div className="text-sm font-semibold text-zinc-100">
                    {formatSize(size)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* Quick Actions */}
        <div className="col-span-12 lg:col-span-4 rounded-3xl bg-surface-2/30 ring-1 ring-overlay/5 border border-border-subtle/30 p-6 flex flex-col h-full">
          <p className="text-[11px] font-semibold uppercase tracking-widest text-zinc-400 mb-4">{t('quickActions')}</p>
          <div className="grid grid-cols-2 gap-3 flex-1">
            <button onClick={onUploadClick} className="p-3.5 bg-base/60 hover:bg-base rounded-xl border border-border-subtle/40 hover:border-indigo-500/50 transition-all flex flex-col justify-between text-left group focus:ring-2 focus:ring-indigo-500 focus:outline-none">
              <span className="grid size-8 place-items-center rounded-lg bg-indigo-500/15 text-indigo-400 group-hover:bg-indigo-500/25 transition-colors mb-2">
                <Upload className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-200 truncate whitespace-nowrap">{t('uploadFiles')}</p>
                <p className="text-[11px] text-zinc-400 mt-0.5 truncate">{t('uploadFilesHint')}</p>
              </div>
            </button>
            <button onClick={onUploadFolderClick || onUploadClick} className="p-3.5 bg-base/60 hover:bg-base rounded-xl border border-border-subtle/40 hover:border-indigo-500/50 transition-all flex flex-col justify-between text-left group focus:ring-2 focus:ring-indigo-500 focus:outline-none">
              <span className="grid size-8 place-items-center rounded-lg bg-indigo-500/15 text-indigo-400 group-hover:bg-indigo-500/25 transition-colors mb-2">
                <FolderPlus className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-200 truncate whitespace-nowrap">{t('uploadFolder')}</p>
                <p className="text-[11px] text-zinc-400 mt-0.5 truncate">{t('uploadFolderHint')}</p>
              </div>
            </button>
            <button onClick={onNewFolderClick} className="p-3.5 bg-base/60 hover:bg-base rounded-xl border border-border-subtle/40 hover:border-indigo-500/50 transition-all flex flex-col justify-between text-left group focus:ring-2 focus:ring-indigo-500 focus:outline-none">
              <span className="grid size-8 place-items-center rounded-lg bg-indigo-500/15 text-indigo-400 group-hover:bg-indigo-500/25 transition-colors mb-2">
                <Folder className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-200 truncate whitespace-nowrap">{t('newFolder')}</p>
                <p className="text-[11px] text-zinc-400 mt-0.5 truncate">{t('newFolderHint')}</p>
              </div>
            </button>
            <button onClick={onSharedLinksClick} className="p-3.5 bg-base/60 hover:bg-base rounded-xl border border-border-subtle/40 hover:border-indigo-500/50 transition-all flex flex-col justify-between text-left group focus:ring-2 focus:ring-indigo-500 focus:outline-none">
              <span className="grid size-8 place-items-center rounded-lg bg-indigo-500/15 text-indigo-400 group-hover:bg-indigo-500/25 transition-colors mb-2">
                <Share2 className="w-4 h-4" />
              </span>
              <div className="min-w-0">
                <p className="text-sm font-medium text-zinc-200 truncate whitespace-nowrap">{t('sharedLinks')}</p>
                <p className="text-[11px] text-zinc-400 mt-0.5 truncate">{t('sharedLinksHint')}</p>
              </div>
            </button>
          </div>
        </div>

        {/* Recent Activity */}
        <div className="col-span-12 lg:col-span-8 rounded-3xl bg-surface-2/30 ring-1 ring-overlay/5 border border-border-subtle/30 p-6 flex flex-col h-full">
          <div className="flex items-center justify-between mb-4">
            <h3 className="text-base font-medium text-zinc-200" style={{ fontFamily: "'Space Grotesk', sans-serif" }}>{t('recentlyChanged')}</h3>
          </div>
          <div className="rounded-2xl bg-surface-2/20 ring-1 ring-overlay/5 overflow-hidden">
            {recentFiles.length > 0 ? (
              <div className="divide-y divide-overlay/5">
                {recentFiles.map(file => (
                  <div key={file.id} 
                    className="flex items-center justify-between p-4 hover:bg-overlay/5 transition-colors cursor-pointer"
                    onClick={() => onNavigateToFile?.(file.parentId || 'root', file.id)}
                  >
                    <div className="flex items-center gap-4 min-w-0">
                      <div className="grid size-9 place-items-center rounded-lg bg-indigo-500/10 text-indigo-400 shrink-0 text-xs font-bold">
                        {file.name.slice(0, 2).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-zinc-200">{file.name}</p>
                        <p className="text-[11px] text-zinc-400">{formatSize(file.size || 0)}</p>
                      </div>
                    </div>
                    <span className="shrink-0 text-[11px] text-zinc-400">
                      {formatDateShort(file.modifiedAt || file.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-10 text-center">
                <p className="text-sm text-zinc-400">{t('noFilesYet')}</p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
