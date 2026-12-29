import { useCallback, useEffect, useState, lazy, Suspense } from 'react';
import { Trash2, Folder, File, RotateCcw, Loader2, Eye } from 'lucide-react';
import type { VFSNode } from '../../types';
import { vfsService, TRASH_RETENTION_DAYS } from '../../lib/services/vfs.service';
import { usePreferences } from '../../lib/preferences';
const FilePreview = lazy(() => import('../preview/FilePreview').then(m => ({ default: m.FilePreview })));
import { downloadService } from '../../lib/services/download.service';
import { effectiveSize } from '../../lib/crypto';
import { isNetworkError } from '../../lib/robust';

// Keyed by user id: a module-level cache must never show the
// previous account's Trash after sign-out/sign-in on this device.
let trashCache: { userId: string; items: VFSNode[] } | null = null;

export function TrashView({ onChanged, userId }: { onChanged?: () => void; userId?: string }) {
  const { t, formatSize, formatDate } = usePreferences();
  const cacheHit = trashCache && userId && trashCache.userId === userId
    ? trashCache.items : null;
  const [items, setItems] = useState<VFSNode[]>(cacheHit || []);
  const [loading, setLoading] = useState(cacheHit === null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [now] = useState(() => Date.now());
  const [confirm, setConfirm] = useState<{ node: VFSNode | null; emptyAll: boolean } | null>(null);
  const [previewNode, setPreviewNode] = useState<VFSNode | null>(null);

  const load = useCallback(async () => {
    // Cached items (same user only) stay on screen; refresh behind them.
    if (!trashCache || trashCache.userId !== userId) {
      trashCache = null;
      setItems([]);
      setLoading(true);
    }
    try {
      const trashed = await vfsService.loadTrash();
      const ids = new Set(trashed.map((n) => n.id));
      // Show the top item of each deleted tree; contents restore with it.
      const roots = trashed
        .filter((n) => !n.parentId || n.parentId === 'root' || !ids.has(n.parentId))
        .sort((a, b) => new Date(b.deletedAt || 0).getTime() - new Date(a.deletedAt || 0).getTime());
      if (userId) trashCache = { userId, items: roots };
      setItems(roots);
    } catch (err: any) {
      setMessage({ ok: false, text: isNetworkError(err) ? t('networkError') : t('actionFailed', { error: '' }).replace(': ', '') });
    } finally {
      setLoading(false);
    }
  }, [t, userId]);

  useEffect(() => { load(); }, [load]);

  const run = async (id: string, action: () => Promise<void>, successText: string) => {
    setBusyId(id);
    setMessage(null);
    try {
      await action();
      setMessage({ ok: true, text: successText });
      await load();
      onChanged?.();
    } catch (err: any) {
      setMessage({ ok: false, text: isNetworkError(err) ? t('networkError') : t('actionFailed', { error: '' }).replace(': ', '') });
    } finally {
      setBusyId(null);
      setConfirm(null);
    }
  };

  const daysLeft = (node: VFSNode): string => {
    if (!node.deletedAt) return '';
    const elapsed = now - new Date(node.deletedAt).getTime();
    const left = TRASH_RETENTION_DAYS - Math.floor(elapsed / (24 * 60 * 60 * 1000));
    return left <= 0 ? t('expiresToday') : t('daysLeft', { count: left });
  };

  return (
    <div className="flex flex-col gap-6 w-full max-w-3xl animate-[fadeIn_0.3s_ease-out]">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-2xl font-semibold text-zinc-100 tracking-tight flex items-center gap-2">
            <Trash2 className="w-6 h-6 text-indigo-400" /> {t('trash')}
          </h2>
          <p className="text-sm text-zinc-400 mt-1">{t('trashHint')}</p>
        </div>
        {items.length > 0 && (
          <button
            type="button"
            onClick={() => setConfirm({ node: null, emptyAll: true })}
            className="rounded-lg border border-red-500/40 text-red-400 hover:bg-red-500/10 text-sm font-medium px-4 py-2.5 min-h-[44px]"
          >
            {t('emptyTrash')}
          </button>
        )}
      </div>

      {message && (
        <p className={`text-sm rounded-xl border px-4 py-3 break-all ${
          message.ok
            ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
            : 'text-red-400 border-red-500/30 bg-red-500/10'
        }`}>
          {message.text}
        </p>
      )}

      {loading ? (
        <div className="flex items-center gap-3 text-zinc-400 py-10">
          <Loader2 className="w-5 h-5 animate-spin" /> {t('loadingFiles')}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border-subtle/60 bg-surface-2 p-10 text-center">
          <Trash2 className="w-10 h-10 text-zinc-400 mx-auto mb-3" />
          <p className="text-zinc-300 font-medium">{t('trashEmpty')}</p>
        </div>
      ) : (
        <ul className="rounded-2xl border border-border-subtle/60 bg-surface-2 divide-y divide-border-subtle/40 overflow-hidden">
          {items.map((node) => (
            <li key={node.id} className="flex flex-col sm:flex-row sm:items-center gap-3 p-4">
              <div className="flex items-center gap-3 flex-1 min-w-0">
                <span className="grid size-10 place-items-center rounded-lg bg-base/60 border border-border-subtle/40 shrink-0">
                  {node.type === 'folder'
                    ? <Folder className="w-5 h-5 text-zinc-400" />
                    : <File className="w-5 h-5 text-zinc-400" />}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-zinc-200 truncate" title={node.name}>{node.name}</p>
                  <p className="text-xs text-zinc-400">
                    {node.type === 'file' ? `${formatSize(effectiveSize(node))} · ` : ''}
                    {t('deletedOn', { date: formatDate(node.deletedAt) })} · {daysLeft(node)}
                  </p>
                </div>
              </div>
              <div className="flex gap-2 shrink-0 flex-wrap">
                {node.type === 'file' && (
                  <button
                    type="button"
                    onClick={() => setPreviewNode(node)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-border-subtle/60 text-zinc-200 hover:bg-surface-3/40 text-sm font-medium px-3 py-2 min-h-[44px]"
                  >
                    <Eye className="w-4 h-4" /> {t('trashPreview')}
                  </button>
                )}
                <button
                  type="button"
                  disabled={busyId === node.id}
                  onClick={() => run(node.id, () => vfsService.restoreNode(node.id), t('restored', { name: node.name }))}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-medium px-3 py-2 min-h-[44px]"
                >
                  <RotateCcw className="w-4 h-4" /> {t('restore')}
                </button>
                <button
                  type="button"
                  disabled={busyId === node.id}
                  onClick={() => setConfirm({ node, emptyAll: false })}
                  className="rounded-lg border border-red-500/40 text-red-400 hover:bg-red-500/10 disabled:opacity-50 text-sm font-medium px-3 py-2 min-h-[44px]"
                >
                  {t('deleteForever')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {previewNode && (
        <Suspense fallback={null}>
        <FilePreview
          node={previewNode}
          siblings={items}
          inTrash
          onClose={() => setPreviewNode(null)}
          onNavigate={(n) => setPreviewNode(n)}
          onDownload={async (n) => {
            if (n.encryption) {
              setMessage({ ok: false, text: t('previewEncryptedNote') });
              return;
            }
            try {
              await downloadService.downloadNodeToDevice(n.id, n.size || 0, n.name, undefined, n.mimeType);
            } catch (err: any) {
              setMessage({ ok: false, text: isNetworkError(err) ? t('networkError') : t('actionFailed', { error: '' }).replace(': ', '') });
            }
          }}
        />
        </Suspense>
      )}
      {confirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4" role="dialog" aria-modal="true">
          <div className="bg-surface-2 rounded-2xl shadow-2xl w-full max-w-sm border border-border-subtle/60 p-6 max-h-[90dvh] overflow-y-auto">
            <h3 className="text-lg font-semibold text-zinc-100 mb-2">
              {confirm.emptyAll ? t('emptyTrashTitle') : t('deleteForeverTitle')}
            </h3>
            <p className="text-sm text-zinc-400 break-all">
              {confirm.emptyAll
                ? t('emptyTrashHint')
                : t('deleteForeverHint', { name: confirm.node?.name || '' })}
            </p>
            <div className="flex gap-3 mt-6">
              <button
                type="button"
                onClick={() => setConfirm(null)}
                className="flex-1 rounded-lg px-4 py-2.5 text-sm font-medium text-zinc-300 hover:bg-overlay/5 min-h-[44px] border border-border-subtle/60"
              >
                {t('cancel')}
              </button>
              <button
                type="button"
                disabled={busyId !== null}
                onClick={() => {
                  if (confirm.emptyAll) {
                    run('empty', () => vfsService.emptyTrash(), t('trashEmptied'));
                  } else if (confirm.node) {
                    const node = confirm.node;
                    run(node.id, () => vfsService.permanentDeleteNode(node.id), t('deletedForever', { name: node.name }));
                  }
                }}
                className="flex-1 rounded-lg bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white px-4 py-2.5 text-sm font-medium min-h-[44px]"
              >
                {confirm.emptyAll ? t('emptyTrash') : t('deleteForever')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
