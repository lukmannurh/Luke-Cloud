import { useEffect, useState } from 'react';
import { supabase } from '../../lib/services/supabaseClient';
import { downloadService, PREVIEW_MAX_BYTES } from '../../lib/services/download.service';
import type { VFSNode } from '../../types';
import { Download, File as FileIcon, Folder as FolderIcon, Image as ImageIcon, Video as VideoIcon } from 'lucide-react';
import { Card } from '../ui/Card';
import { usePreferences, LanguageToggle, ThemeToggle } from '../../lib/preferences';

const IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'];
const VIDEO_EXTS = ['mp4', 'webm', 'ogg', 'mov'];

function mapNode(data: any): VFSNode {
  return {
    id: data.id,
    name: data.name,
    type: data.is_folder ? 'folder' : 'file',
    size: Number(data.size) || 0,
    path: data.path,
    mimeType: data.mime_type || undefined,
    createdAt: data.raw_ref?.createdAt || new Date().toISOString(),
    modifiedAt: data.raw_ref?.modifiedAt || new Date().toISOString(),
    parentId: data.parent_id || 'root',
    children: [],
    rawRef: data.raw_ref,
    telegramChannelId: data.telegram_channel_id || null,
    isShared: !!data.is_shared,
  };
}

export function AnonymousShareView({ sharedNodeId }: { sharedNodeId: string }) {
  const { t, formatSize } = usePreferences();
  const [node, setNode] = useState<VFSNode | null>(null);
  const [children, setChildren] = useState<VFSNode[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState<'idle' | 'downloading' | 'error'>('idle');
  const [downloadPct, setDownloadPct] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        let rawId = sharedNodeId;
        try { rawId = atob(sharedNodeId); } catch { /* already a raw id */ }
        const { data, error: fetchErr } = await supabase
          .from('vfs_nodes').select('*').eq('id', rawId).maybeSingle();
        if (fetchErr) throw fetchErr;
        if (!data) throw new Error('not found');
        const vfsNode = mapNode(data);
        if (cancelled) return;
        setNode(vfsNode);

        if (vfsNode.type === 'folder') {
          const { data: childrenData } = await supabase
            .from('vfs_nodes').select('*').eq('parent_id', vfsNode.id).limit(10000);
          if (!cancelled && childrenData) {
            setChildren(childrenData.filter((d: any) => !d.is_deleted).map(mapNode));
          }
          return;
        }

        const ext = vfsNode.name.split('.').pop()?.toLowerCase() || '';
        const previewable = IMAGE_EXTS.includes(ext) || VIDEO_EXTS.includes(ext);
        if (previewable && (vfsNode.size || 0) <= PREVIEW_MAX_BYTES) {
          try {
            const blob = await downloadService.downloadNodeById(
              vfsNode.id, vfsNode.size || 0, undefined, vfsNode.mimeType,
            );
            if (!cancelled) setPreviewUrl(URL.createObjectURL(blob));
          } catch {
            if (!cancelled) setPreviewError(true);
          }
        } else {
          setPreviewError(true);
        }
      } catch {
        if (!cancelled) setError(t('sharedNotFound'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedNodeId]);

  const toolbar = (
    <div className="fixed top-4 right-4 z-50 flex items-center gap-2">
      <LanguageToggle compact />
      <ThemeToggle compact />
    </div>
  );

  if (loading) {
    return (
      <div className="min-h-dvh bg-slate-950 flex items-center justify-center p-4">
        {toolbar}
        <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-500" aria-label={t('loadingFiles')} />
      </div>
    );
  }

  if (error || !node) {
    return (
      <div className="min-h-dvh bg-slate-950 flex items-center justify-center p-4">
        {toolbar}
        <Card className="max-w-md w-full p-6 text-center border border-rose-500/20 bg-surface-2 rounded-2xl">
          <p className="text-rose-400 font-medium mb-2">{t('sharedUnavailable')}</p>
          <p className="text-slate-400 text-sm">{error || t('sharedNotFound')}</p>
        </Card>
      </div>
    );
  }

  const ext = node.name.split('.').pop()?.toLowerCase() || '';
  const isImage = IMAGE_EXTS.includes(ext);
  const isVideo = VIDEO_EXTS.includes(ext);
  const tooLargeForPreview = (node.size || 0) > PREVIEW_MAX_BYTES && (isImage || isVideo);

  const handleDownload = async (target: VFSNode) => {
    try {
      setDownloadStatus('downloading');
      setDownloadPct(0);
      await downloadService.downloadNodeToDevice(
        target.id, target.size || 0, target.name,
        (progress) => setDownloadPct(Math.round(progress * 100)),
        target.mimeType,
      );
      setDownloadStatus('idle');
    } catch {
      setDownloadStatus('error');
    }
  };

  return (
    <div className="min-h-dvh bg-slate-950 flex items-center justify-center p-4 sm:p-8">
      {toolbar}
      {node.type === 'folder' ? (
        <Card className="w-full max-w-5xl border border-slate-800 bg-surface-2 shadow-2xl overflow-hidden flex flex-col p-6 min-h-[500px] rounded-2xl">
          <div className="flex items-center gap-4 mb-6 pb-4 border-b border-slate-800">
            <div className="w-12 h-12 rounded-xl bg-indigo-500/10 flex items-center justify-center shrink-0">
              <FolderIcon className="w-6 h-6 text-indigo-400" />
            </div>
            <div className="min-w-0">
              <h1 className="text-2xl font-bold text-zinc-100 tracking-tight truncate">{node.name}</h1>
              <p className="text-slate-400 text-sm">{t('publicFolder')} · {t('itemsCount', { count: children.length })}</p>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4 overflow-y-auto">
            {children.map((child) => (
              <a
                key={child.id}
                href={`/share/${btoa(child.id)}`}
                target="_blank" rel="noopener noreferrer"
                className="flex items-center gap-3 p-4 rounded-xl border border-slate-800 bg-surface-2 hover:bg-surface-hover transition-all min-h-[44px]"
              >
                {child.type === 'folder'
                  ? <FolderIcon className="w-5 h-5 text-indigo-400 shrink-0" />
                  : <FileIcon className="w-5 h-5 text-slate-400 shrink-0" />}
                <div className="overflow-hidden">
                  <p className="text-sm font-medium text-slate-200 truncate">{child.name}</p>
                  {child.type !== 'folder' && (
                    <p className="text-xs text-slate-400">{formatSize(child.size || 0)}</p>
                  )}
                </div>
              </a>
            ))}
            {children.length === 0 && (
              <div className="col-span-full py-12 text-center text-slate-400">{t('emptyFolder')}</div>
            )}
          </div>
          <p className="text-xs text-slate-400 text-center mt-6">{t('sharedVia')}</p>
        </Card>
      ) : (
        <Card className="w-full max-w-4xl border border-slate-800 bg-surface-2 shadow-2xl overflow-hidden flex flex-col md:flex-row rounded-2xl">
          <div className="flex-1 bg-black/40 min-h-[300px] flex items-center justify-center p-6 border-b md:border-b-0 md:border-r border-slate-800">
            {previewUrl && !previewError ? (
              <>
                {isImage && <img src={previewUrl} alt={node.name} className="max-h-[60vh] object-contain rounded-lg shadow-lg" onError={() => setPreviewError(true)} />}
                {isVideo && <video src={previewUrl} controls className="max-h-[60vh] rounded-lg shadow-lg" onError={() => setPreviewError(true)} />}
              </>
            ) : (
              <div className="text-slate-400 flex flex-col items-center text-center p-4">
                <div className="w-16 h-16 rounded-2xl bg-slate-800 flex items-center justify-center mb-3">
                  {isImage
                    ? <ImageIcon className="w-8 h-8 text-slate-400" />
                    : isVideo
                      ? <VideoIcon className="w-8 h-8 text-slate-400" />
                      : <FileIcon className="w-8 h-8 text-slate-400" />}
                </div>
                <p className="text-slate-300 font-medium text-sm">{t('previewUnavailable')}</p>
                <p className="text-slate-400 text-xs mt-1 max-w-sm">
                  {tooLargeForPreview
                    ? t('previewTooLarge', { size: formatSize(node.size || 0), limit: formatSize(PREVIEW_MAX_BYTES) })
                    : t('previewUseDownload')}
                </p>
              </div>
            )}
          </div>
          <div className="w-full md:w-80 p-6 flex flex-col bg-surface-2">
            <div className="mb-8">
              <h1 className="text-xl font-bold text-zinc-100 mb-2 break-all">{node.name}</h1>
              <div className="flex items-center gap-2 text-sm text-slate-400">
                <span className="bg-slate-800 px-2 py-1 rounded font-mono text-xs uppercase">{ext || t('file')}</span>
                <span>{formatSize(node.size || 0)}</span>
              </div>
            </div>
            <div className="mt-auto space-y-4">
              <button
                type="button"
                onClick={() => handleDownload(node)}
                disabled={downloadStatus === 'downloading'}
                className="w-full flex items-center justify-center gap-2 px-4 py-3 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white rounded-lg font-medium transition-colors min-h-[44px]"
              >
                <Download className="w-5 h-5" />
                {downloadStatus === 'downloading'
                  ? `${t('downloadingChunks')} ${downloadPct}%`
                  : downloadStatus === 'error'
                    ? t('downloadRetry')
                    : t('downloadFile')}
              </button>
              <p className="text-xs text-slate-400 text-center">{t('sharedVia')}</p>
            </div>
          </div>
        </Card>
      )}
    </div>
  );
}
