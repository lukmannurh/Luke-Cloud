import { useCallback, useEffect, useState, lazy, Suspense } from 'react';
import { supabase } from '../../lib/services/supabaseClient';
import { downloadService } from '../../lib/services/download.service';
import type { VFSNode } from '../../types';
import {
  Download, File as FileIcon, Folder as FolderIcon, Lock, ChevronLeft,
} from 'lucide-react';
import { Card } from '../ui/Card';
import { usePreferences, LanguageToggle, ThemeToggle } from '../../lib/preferences';
const FilePreview = lazy(() => import('../preview/FilePreview').then(m => ({ default: m.FilePreview })));
import { effectiveSize } from '../../lib/crypto';
import { withTimeout } from '../../lib/robust';

function mapNode(data: any): VFSNode {
  return {
    id: data.id,
    name: data.name,
    type: data.is_folder ? 'folder' : 'file',
    size: Number(data.size) || 0,
    path: '/' + data.name,
    mimeType: data.mime_type || undefined,
    parentId: data.parent_id || 'root',
    children: [],
    rawRef: data.encryption ? { encryption: data.encryption } : null,
    encryption: data.encryption || null,
    isShared: true,
  };
}

async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * Public share page. The URL carries a random capability token;
 * only its hash is stored server-side. Without a valid, unexpired,
 * unrevoked token nothing is listed and no chunk data is exposed.
 */
export function AnonymousShareView({ shareToken }: { shareToken: string }) {
  const { t, formatSize } = usePreferences();
  const [node, setNode] = useState<VFSNode | null>(null);
  const [children, setChildren] = useState<VFSNode[]>([]);
  const [rootId, setRootId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [previewNode, setPreviewNode] = useState<VFSNode | null>(null);
  const [downloadStatus, setDownloadStatus] = useState<'idle' | 'downloading' | 'error'>('idle');
  const [downloadPct, setDownloadPct] = useState(0);
  const [passphraseFor, setPassphraseFor] = useState<VFSNode | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [passError, setPassError] = useState('');

  const load = useCallback(async (childId?: string) => {
    setLoading(true);
    try {
      const tokenHash = await sha256Hex(shareToken);
      const { data, error: rpcErr } = await withTimeout(supabase.rpc('get_shared_node', {
        p_token_hash: tokenHash,
        p_child_id: childId || null,
      }), 20_000) as any;
      if (rpcErr || !data?.node) throw new Error('not found');
      setNode(mapNode(data.node));
      setChildren((data.children || []).map(mapNode));
      setRootId(data.root_id || null);
      setError('');
    } catch {
      setError(t('sharedNotFound'));
      setNode(null);
    } finally {
      setLoading(false);
    }
  }, [shareToken, t]);

  useEffect(() => { load(); }, [load]);

  const toolbar = (
    <header className="w-full max-w-5xl mx-auto flex items-center justify-between gap-3 px-4 sm:px-6 pt-4">
      <span className="text-base font-bold text-zinc-100 tracking-tight truncate">Luke Cloud</span>
      <div className="flex items-center gap-2 shrink-0">
        <LanguageToggle compact />
        <ThemeToggle compact />
      </div>
    </header>
  );

  const doDownload = async (target: VFSNode, pass?: string) => {
    if (downloadStatus === 'downloading') return;
    try {
      setDownloadStatus('downloading');
      setDownloadPct(0);
      setPassError('');
      if (target.encryption) {
        if (!pass) { setPassphraseFor(target); setDownloadStatus('idle'); return; }
        await downloadService.downloadEncryptedToDevice(
          target, pass, (p) => setDownloadPct(Math.round(p * 100)), shareToken,
        );
      } else {
        await downloadService.downloadNodeToDevice(
          target.id, target.size || 0, target.name,
          (progress) => setDownloadPct(Math.round(progress * 100)),
          target.mimeType, shareToken,
        );
      }
      setDownloadStatus('idle');
      setPassphraseFor(null);
      setPassphrase('');
    } catch (e: any) {
      if (e?.message === 'WRONG_PASSPHRASE') setPassError(t('passphraseWrong'));
      setDownloadStatus('error');
    }
  };

  if (loading && !node) {
    return (
      <div className="min-h-dvh bg-base flex flex-col">
        {toolbar}
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-indigo-500" aria-label={t('loadingFiles')} />
        </div>
      </div>
    );
  }

  if (error || !node) {
    return (
      <div className="min-h-dvh bg-base flex flex-col">
        {toolbar}
        <div className="flex-1 flex items-center justify-center p-4">
        <Card className="max-w-md w-full p-6 text-center border border-rose-500/20 bg-surface-2 rounded-2xl">
          <p className="text-rose-400 font-medium mb-2">{t('sharedUnavailable')}</p>
          <p className="text-zinc-400 text-sm break-all">{error || t('sharedNotFound')}</p>
          <button type="button" onClick={() => load()}
            className="mt-4 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium px-5 min-h-[44px]">
            {t('retry')}
          </button>
        </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-dvh bg-base flex flex-col">
      {toolbar}
      <main className="flex-1 w-full max-w-5xl mx-auto flex flex-col justify-center px-4 sm:px-6 py-6">
        {node.type === 'folder' ? (
          <Card className="w-full border border-border-subtle/40 bg-surface-2 shadow-2xl overflow-hidden flex flex-col p-4 sm:p-6 rounded-2xl">
            <div className="flex items-center gap-4 mb-6 pb-4 border-b border-border-subtle/40">
              {rootId && node.id !== rootId && (
                <button type="button" aria-label={t('back')} onClick={() => load()}
                  className="grid size-11 place-items-center rounded-lg text-zinc-200 hover:bg-surface-3/40 shrink-0">
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}
              <div className="w-12 h-12 rounded-xl bg-indigo-500/10 flex items-center justify-center shrink-0">
                <FolderIcon className="w-6 h-6 text-indigo-400" />
              </div>
              <div className="min-w-0">
                <h1 className="text-xl sm:text-2xl font-bold text-zinc-100 tracking-tight break-all" title={node.name}>{node.name}</h1>
                <p className="text-zinc-400 text-sm">{t('publicFolder')} · {t('itemsCount', { count: children.length })}</p>
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 overflow-y-auto max-h-[60dvh]">
              {children.map((child) => (
                <button
                  key={child.id} type="button"
                  onClick={() => child.type === 'folder' ? load(child.id) : setPreviewNode(child)}
                  className="flex items-center gap-3 p-4 rounded-xl border border-border-subtle/40 bg-surface-2 hover:bg-surface-hover transition-all min-h-[44px] text-left"
                >
                  {child.type === 'folder'
                    ? <FolderIcon className="w-5 h-5 text-indigo-400 shrink-0" />
                    : <FileIcon className="w-5 h-5 text-zinc-400 shrink-0" />}
                  <div className="overflow-hidden flex-1 min-w-0">
                    <p className="text-sm font-medium text-zinc-200 truncate flex items-center gap-1.5">
                      {child.encryption && <Lock className="w-3.5 h-3.5 text-indigo-400 shrink-0" aria-label={t('encrypted')} />}
                      <span className="truncate">{child.name}</span>
                    </p>
                    {child.type !== 'folder' && (
                      <p className="text-xs text-zinc-400">{formatSize(effectiveSize(child))}</p>
                    )}
                  </div>
                </button>
              ))}
              {children.length === 0 && (
                <div className="col-span-full py-12 text-center text-zinc-400">{t('emptyFolder')}</div>
              )}
            </div>
            <p className="text-xs text-zinc-400 text-center mt-6">{t('sharedVia')}</p>
          </Card>
        ) : (
          <Card className="w-full max-w-xl mx-auto border border-border-subtle/40 bg-surface-2 shadow-2xl p-5 sm:p-6 rounded-2xl">
            <div className="flex flex-col items-center text-center">
              <div className="w-16 h-16 rounded-2xl bg-indigo-500/10 flex items-center justify-center mb-4">
                {node.encryption
                  ? <Lock className="w-8 h-8 text-indigo-400" />
                  : <FileIcon className="w-8 h-8 text-indigo-400" />}
              </div>
              <h1 className="text-xl font-bold text-zinc-100 mb-2 break-all">{node.name}</h1>
              <p className="text-sm text-zinc-400 mb-6">{formatSize(effectiveSize(node))}</p>
              <div className="flex flex-col sm:flex-row gap-3 w-full max-w-md">
                <button type="button" onClick={() => setPreviewNode(node)}
                  className="flex-1 px-4 py-3 border border-indigo-500/50 text-indigo-300 hover:bg-indigo-500/10 rounded-lg font-medium min-h-[44px]">
                  {t('preview')}
                </button>
                <button type="button" onClick={() => doDownload(node)}
                  disabled={downloadStatus === 'downloading'}
                  className="flex-1 flex items-center justify-center gap-2 px-4 py-3 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 text-white rounded-lg font-medium min-h-[44px]">
                  <Download className="w-5 h-5" />
                  {downloadStatus === 'downloading'
                    ? `${t('downloadingChunks')} ${downloadPct}%`
                    : downloadStatus === 'error' ? t('downloadRetry') : t('downloadFile')}
                </button>
              </div>
              <p className="text-xs text-zinc-400 mt-6">{t('sharedVia')}</p>
            </div>
          </Card>
        )}
      </main>

      {previewNode && (
        <Suspense fallback={null}>
        <FilePreview
          node={previewNode}
          siblings={children.length ? children : [previewNode]}
          shareToken={shareToken}
          onClose={() => setPreviewNode(null)}
          onNavigate={(n) => setPreviewNode(n)}
          onDownload={(n) => doDownload(n)}
        />
        </Suspense>
      )}

      {passphraseFor && (
        <div className="fixed inset-0 z-[90] bg-black/60 flex items-center justify-center p-4" role="dialog" aria-modal="true">
          <div className="bg-surface-2 rounded-2xl w-full max-w-sm border border-border-subtle/60 p-6">
            <h3 className="text-lg font-semibold text-zinc-100 mb-2 flex items-center gap-2">
              <Lock className="w-5 h-5 text-indigo-400" /> {t('encrypted')}
            </h3>
            <p className="text-sm text-zinc-400 mb-4">{t('encryptedShareNote')}</p>
            <label className="block">
              <span className="text-sm text-zinc-300">{t('passphrase')}</span>
              <input type="password" value={passphrase} autoComplete="current-password"
                onChange={(e) => setPassphrase(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') doDownload(passphraseFor, passphrase); }}
                className="mt-1 w-full rounded-lg border border-border-subtle/60 bg-base px-3 py-2.5 text-zinc-100 min-h-[44px] focus:ring-2 focus:ring-indigo-500 focus:outline-none" />
            </label>
            {passError && <p className="text-sm text-rose-400 mt-3" role="alert">{passError}</p>}
            <div className="flex gap-3 mt-5">
              <button type="button" onClick={() => { setPassphraseFor(null); setPassphrase(''); }}
                className="flex-1 rounded-lg px-4 py-2.5 text-zinc-300 hover:bg-overlay/5 min-h-[44px]">
                {t('cancel')}
              </button>
              <button type="button" disabled={!passphrase || downloadStatus === 'downloading'}
                onClick={() => doDownload(passphraseFor, passphrase)}
                className="flex-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-4 py-2.5 font-medium min-h-[44px]">
                {t('download')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
