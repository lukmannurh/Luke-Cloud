import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from 'react';
import {
  X, Download, ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Info,
  File, FileArchive, FileText, FileAudio, Lock, Loader2, AlertTriangle,
} from 'lucide-react';
import type { VFSNode } from '../../types';
import { usePreferences } from '../../lib/preferences';
import { downloadService, saveBlobToDevice } from '../../lib/services/download.service';
import {
  previewKind, videoStreamable, audioStreamable,
  BLOB_PREVIEW_MAX_BYTES, TEXT_PREVIEW_MAX_BYTES, extOf,
} from '../../lib/preview';
import { encryptionOf, effectiveSize } from '../../lib/crypto';
import { useFocusTrap, isTypingTarget } from '../../lib/focus-trap';

const PdfPreview = lazy(() => import('./PdfPreview').then((m) => ({ default: m.PdfPreview })));

interface Props {
  node: VFSNode;
  siblings?: VFSNode[];
  onClose: () => void;
  onDownload: (node: VFSNode) => void;
  onNavigate?: (node: VFSNode) => void;
  shareToken?: string;
  inTrash?: boolean;
}

/**
 * Google-Drive-style preview: image (zoom, prev/next), streaming
 * video/audio (Range seek, no whole-file download), PDF pages,
 * text/CSV/JSON/Markdown, documents/archives as icon + info +
 * download. Encrypted files ask for the passphrase first.
 * Browser Back closes the preview before leaving the folder/app.
 */
export function FilePreview({
  node, siblings = [], onClose, onDownload, onNavigate, shareToken, inTrash,
}: Props) {
  const { t, formatSize, formatDate } = usePreferences();
  const kind = previewKind(node.name, node.mimeType);
  const enc = encryptionOf(node);
  const size = effectiveSize(node);
  const [streamUrl, setStreamUrl] = useState<string | null>(null);
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [blob, setBlob] = useState<Blob | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [zoom, setZoom] = useState(1);
  const [showInfo, setShowInfo] = useState(false);
  const [passphrase, setPassphrase] = useState('');
  const [unlocked, setUnlocked] = useState(!enc);
  const [unlocking, setUnlocking] = useState(false);
  const closeRef = useRef(onClose);
  const trapRef = useFocusTrap<HTMLDivElement>();
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  const pushedRef = useRef(false);

  const files = useMemo(() => siblings.filter((n) => n.type === 'file'), [siblings]);
  const index = files.findIndex((n) => n.id === node.id);
  const prev = index > 0 ? files[index - 1] : null;
  const next = index >= 0 && index < files.length - 1 ? files[index + 1] : null;

  const handleClose = useCallback(() => {
    if (pushedRef.current) {
      pushedRef.current = false;
      window.history.back();
    } else {
      closeRef.current();
    }
  }, []);

  useEffect(() => {
    window.history.pushState({ lukePreview: node.id }, '');
    pushedRef.current = true;
    const onPop = () => { pushedRef.current = false; closeRef.current(); };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
      // Arrows move the caret while typing (passphrase field).
      if (isTypingTarget(e)) return;
      if (e.key === 'ArrowLeft' && prev && onNavigate) onNavigate(prev);
      if (e.key === 'ArrowRight' && next && onNavigate) onNavigate(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleClose, prev, next, onNavigate]);

  // Release the decrypted blob URL when the preview closes so a
  // large preview does not stay in memory.
  useEffect(() => () => {
    setBlobUrl((url) => { if (url) URL.revokeObjectURL(url); return null; });
  }, []);

  useEffect(() => {
    setZoom(1); setError(''); setText(null); setStreamUrl(null);
    setBlob(null); setUnlocked(!encryptionOf(node)); setPassphrase('');
    if (blobUrl) { URL.revokeObjectURL(blobUrl); setBlobUrl(null); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  useEffect(() => {
    if (!unlocked || enc) return;
    let cancelled = false;
    (async () => {
      try {
        setLoading(true); setError('');
        if (kind === 'image' || kind === 'pdf' ||
            (kind === 'video' && videoStreamable(node.name, node.mimeType)) ||
            (kind === 'audio' && audioStreamable(node.name))) {
          if (kind === 'image' && size > BLOB_PREVIEW_MAX_BYTES && !enc) {
            // Images stream too; the cap only applies to blob paths.
          }
          const url = await downloadService.previewStreamUrl(node.id, shareToken);
          if (!cancelled) setStreamUrl(url);
        } else if (['text', 'csv', 'json', 'markdown'].includes(kind)) {
          const want = Math.min(size || TEXT_PREVIEW_MAX_BYTES, TEXT_PREVIEW_MAX_BYTES);
          if (want === 0) { if (!cancelled) setText(''); return; }
          const { buffer } = await downloadService.fetchSegment(
            node.id, 0, want, undefined, shareToken,
          );
          if (!cancelled) setText(new TextDecoder('utf-8', { fatal: false }).decode(buffer));
        }
      } catch (e: any) {
        if (!cancelled) setError(e?.message || t('previewFailed'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id, unlocked]);

  const unlock = async () => {
    if (!enc) return;
    if (size > BLOB_PREVIEW_MAX_BYTES) {
      setError(t('downloadEncryptedTooLargePreview'));
      return;
    }
    try {
      setUnlocking(true); setError('');
      const decrypted = await downloadService.downloadEncryptedBlob(
        node, passphrase, undefined, shareToken,
      );
      setBlob(decrypted);
      setBlobUrl(URL.createObjectURL(decrypted));
      if (['text', 'csv', 'json', 'markdown'].includes(kind)) {
        setText((await decrypted.text()).slice(0, TEXT_PREVIEW_MAX_BYTES));
      }
      setUnlocked(true);
    } catch (e: any) {
      setError(e?.message === 'WRONG_PASSPHRASE' ? t('passphraseWrong') : (e?.message || t('previewFailed')));
    } finally {
      setUnlocking(false);
    }
  };

  const handleDownload = () => {
    if (enc && blob) { saveBlobToDevice(blob, node.name); return; }
    onDownload(node);
  };

  const icon = kind === 'archive'
    ? <FileArchive className="w-14 h-14 text-amber-500" />
    : kind === 'audio'
      ? <FileAudio className="w-14 h-14 text-violet-500" />
      : kind === 'document' || kind === 'pdf'
        ? <FileText className="w-14 h-14 text-rose-500" />
        : <File className="w-14 h-14 text-zinc-400" />;

  const infoPanel = (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm text-left">
      <dt className="text-zinc-400">{t('name')}</dt>
      <dd className="text-zinc-100 break-all">{node.name}</dd>
      <dt className="text-zinc-400">{t('size')}</dt>
      <dd className="text-zinc-100">{formatSize(size)}</dd>
      <dt className="text-zinc-400">{t('type')}</dt>
      <dd className="text-zinc-100">{(extOf(node.name) || t('file')).toUpperCase()}{node.mimeType ? ` · ${node.mimeType}` : ''}</dd>
      {node.modifiedAt && (<>
        <dt className="text-zinc-400">{t('modified')}</dt>
        <dd className="text-zinc-100">{formatDate(node.modifiedAt)}</dd>
      </>)}
      {enc && (<>
        <dt className="text-zinc-400">{t('encrypted')}</dt>
        <dd className="text-zinc-100">AES-GCM · PBKDF2-SHA256</dd>
      </>)}
    </dl>
  );

  const fallback = (message: string) => (
    <div className="m-auto text-center p-6 flex flex-col items-center max-w-lg">
      <div className="mb-4">{icon}</div>
      <h4 className="text-lg font-semibold text-zinc-100 mb-2">{t('previewUnavailable')}</h4>
      <p className="text-sm text-zinc-400 mb-5 leading-relaxed">{message}</p>
      <div className="mb-5 w-full max-w-sm">{infoPanel}</div>
      <button type="button" aria-label={t('download')} title={t('download')} onClick={handleDownload}
        className="bg-indigo-600 hover:bg-indigo-500 text-white px-6 py-3 rounded-xl font-semibold flex items-center gap-2 min-h-[44px]">
        <Download className="w-4 h-4" /> {t('downloadFile')}
      </button>
    </div>
  );

  const renderText = () => {
    if (text === null) return null;
    const truncated = size > TEXT_PREVIEW_MAX_BYTES;
    const note = truncated ? (
      <p className="text-xs text-zinc-400 px-4 py-2 border-b border-border-subtle/40">
        {t('previewTextTruncated', { limit: formatSize(TEXT_PREVIEW_MAX_BYTES), size: formatSize(size) })}
      </p>
    ) : null;
    if (kind === 'csv') {
      const rows = text.split(/\r?\n/).filter((l) => l.length).slice(0, 200)
        .map((line) => line.split(/[,;\t]/).map((c) => c.replace(/^"|"$/g, '')));
      return (
        <div className="flex flex-col h-full min-h-0">
          {note}
          <div className="overflow-auto p-2">
            <table className="text-sm text-zinc-200 border-collapse">
              <tbody>
                {rows.map((row, i) => (
                  <tr key={i} className={i === 0 ? 'font-semibold bg-surface-3/40' : ''}>
                    {row.map((cell, j) => (
                      <td key={j} className="border border-border-subtle/40 px-3 py-1.5 whitespace-nowrap">{cell}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      );
    }
    let display = text;
    if (kind === 'json') {
      try { display = JSON.stringify(JSON.parse(text), null, 2); } catch { /* raw */ }
    }
    if (kind === 'markdown') {
      return (
        <div className="flex flex-col h-full min-h-0">
          {note}
          <div className="overflow-auto p-5 text-zinc-100 leading-relaxed">
            {display.split(/\r?\n/).map((line, i) => {
              const h = /^(#{1,4})\s+(.*)/.exec(line);
              if (h) {
                const cls = h[1].length === 1 ? 'text-2xl font-bold mt-4 mb-2'
                  : h[1].length === 2 ? 'text-xl font-bold mt-4 mb-2'
                  : 'text-lg font-semibold mt-3 mb-1';
                return <p key={i} className={cls}>{h[2].replace(/\*\*/g, '')}</p>;
              }
              if (!line.trim()) return <div key={i} className="h-3" />;
              return <p key={i} className="mb-1 whitespace-pre-wrap break-words">{line.replace(/\*\*/g, '')}</p>;
            })}
          </div>
        </div>
      );
    }
    return (
      <div className="flex flex-col h-full min-h-0">
        {note}
        <pre className="overflow-auto p-4 text-sm leading-relaxed text-zinc-100 whitespace-pre-wrap break-words font-mono">{display}</pre>
      </div>
    );
  };

  const renderBody = () => {
    if (enc && !unlocked) {
      return (
        <div className="m-auto text-center p-6 flex flex-col items-center max-w-md w-full">
          <Lock className="w-12 h-12 text-indigo-400 mb-4" />
          <h4 className="text-lg font-semibold text-zinc-100 mb-2">{t('encrypted')}</h4>
          <p className="text-sm text-zinc-400 mb-5">
            {shareToken ? t('encryptedShareNote') : t('previewEncryptedNote')}
          </p>
          <label className="w-full text-left">
            <span className="text-sm text-zinc-300">{t('passphrase')}</span>
            <input
              type="password" value={passphrase} autoComplete="current-password"
              onChange={(e) => setPassphrase(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') unlock(); }}
              className="mt-1 w-full rounded-lg border border-border-subtle/60 bg-surface-2 px-3 py-2.5 text-zinc-100 min-h-[44px] focus:ring-2 focus:ring-indigo-500 focus:outline-none"
            />
          </label>
          {error && <p className="text-sm text-rose-400 mt-3" role="alert">{error}</p>}
          <button type="button" onClick={unlock} disabled={unlocking || !passphrase}
            className="mt-5 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white px-6 py-3 rounded-xl font-semibold min-h-[44px] w-full">
            {unlocking ? t('unlocking') : t('unlock')}
          </button>
          <button type="button" aria-label={t('download')} title={t('download')} onClick={handleDownload}
            className="mt-3 text-sm text-zinc-300 underline min-h-[44px] px-4">
            {t('downloadFile')}
          </button>
        </div>
      );
    }
    if (loading) {
      return (
        <div className="m-auto flex items-center gap-3 text-zinc-300 py-16">
          <Loader2 className="w-5 h-5 animate-spin" /> {t('loadingPreview')}
        </div>
      );
    }
    if (error && !streamUrl && !blobUrl && text === null) {
      return (
        <div className="m-auto text-center p-6 flex flex-col items-center max-w-lg">
          <AlertTriangle className="w-12 h-12 text-rose-400 mb-4" />
          <h4 className="text-lg font-semibold text-zinc-100 mb-2">{t('previewFailed')}</h4>
          <p className="text-sm text-zinc-400 mb-5">{error}</p>
          <button type="button" aria-label={t('download')} title={t('download')} onClick={handleDownload}
            className="bg-indigo-600 hover:bg-indigo-500 text-white px-6 py-3 rounded-xl font-semibold flex items-center gap-2 min-h-[44px]">
            <Download className="w-4 h-4" /> {t('downloadFile')}
          </button>
        </div>
      );
    }
    const mediaUrl = blobUrl || streamUrl;
    switch (kind) {
      case 'image':
        return mediaUrl ? (
          <div className="flex flex-col h-full min-h-0">
            <div className="flex-1 overflow-auto bg-zinc-950/70 rounded-lg flex items-center justify-center p-2">
              <img src={mediaUrl} alt={node.name} draggable={false}
                onClick={() => setZoom((z) => (z === 1 ? 2 : 1))}
                onError={() => setError(t('previewFailedHint'))}
                style={{ transform: `scale(${zoom})` }}
                className="max-h-full max-w-full object-contain transition-transform cursor-zoom-in" />
            </div>
            <div className="flex items-center justify-center gap-2 pt-3">
              <button type="button" aria-label={t('zoomOut')} onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.5).toFixed(2)))}
                className="grid size-11 place-items-center rounded-lg border border-border-subtle/60 text-zinc-200 hover:bg-surface-3/40">
                <ZoomOut className="w-5 h-5" />
              </button>
              <button type="button" onClick={() => setZoom(1)}
                className="text-sm text-zinc-200 px-3 min-h-[44px] rounded-lg border border-border-subtle/60 hover:bg-surface-3/40">
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" aria-label={t('zoomIn')} onClick={() => setZoom((z) => Math.min(4, +(z + 0.5).toFixed(2)))}
                className="grid size-11 place-items-center rounded-lg border border-border-subtle/60 text-zinc-200 hover:bg-surface-3/40">
                <ZoomIn className="w-5 h-5" />
              </button>
            </div>
          </div>
        ) : null;
      case 'video':
        if (!videoStreamable(node.name, node.mimeType) && !blobUrl) {
          return fallback(t('previewVideoUnsupported'));
        }
        return mediaUrl ? (
          <div className="flex flex-col h-full min-h-0">
            <div className="flex-1 bg-black rounded-lg flex items-center justify-center overflow-hidden">
              <video src={mediaUrl} controls autoPlay playsInline
                className="max-h-full w-full" onError={() => setError(t('previewVideoUnsupported'))} />
            </div>
            {!enc && <p className="text-xs text-zinc-400 text-center pt-2">{t('previewStreamNote')}</p>}
          </div>
        ) : null;
      case 'audio':
        if (!audioStreamable(node.name) && !blobUrl) return fallback(t('previewAudioUnsupported'));
        return mediaUrl ? (
          <div className="m-auto text-center p-6 flex flex-col items-center w-full max-w-md">
            <div className="mb-4">{icon}</div>
            <p className="text-zinc-100 font-medium break-all mb-5">{node.name}</p>
            <audio src={mediaUrl} controls autoPlay className="w-full"
              onError={() => setError(t('previewAudioUnsupported'))} />
            {!enc && <p className="text-xs text-zinc-400 mt-3">{t('previewStreamNote')}</p>}
          </div>
        ) : null;
      case 'pdf':
        return (streamUrl || blob) ? (
          <Suspense fallback={<div className="m-auto text-zinc-300 py-16">{t('loadingPreview')}</div>}>
            <PdfPreview url={streamUrl || undefined} blob={blob || undefined} />
          </Suspense>
        ) : null;
      case 'text': case 'csv': case 'json': case 'markdown':
        return renderText();
      case 'document':
        return fallback(t('previewDocument'));
      case 'archive':
        return fallback(t('previewArchive'));
      default:
        return fallback(t('previewOther'));
    }
  };

  return (
    <div ref={trapRef} className="fixed inset-0 z-[80] bg-black/70 backdrop-blur-sm flex items-stretch sm:items-center justify-center sm:p-4"
      role="dialog" aria-modal="true" aria-label={`${t('preview')}: ${node.name}`}>
      <div className="bg-surface-2 w-full max-w-5xl shadow-2xl flex flex-col max-h-dvh sm:max-h-[92dvh] sm:rounded-2xl border border-border-subtle/40">
        <div className="flex items-center gap-2 px-4 py-3 border-b border-border-subtle/40 shrink-0">
          <div className="min-w-0 flex-1">
            <h3 data-testid="file-name" className="text-base sm:text-lg font-semibold text-zinc-100 truncate flex items-center gap-2">
              {enc && <Lock className="w-4 h-4 text-indigo-400 shrink-0" aria-label={t('encrypted')} />}
              <span className="truncate">{node.name}</span>
            </h3>
            <p className="text-xs text-zinc-400">
              {formatSize(size)}{inTrash ? ` · ${t('previewFromTrash')}` : ''}
              {index >= 0 && files.length > 1 ? ` · ${index + 1}/${files.length}` : ''}
            </p>
          </div>
          <button type="button" aria-label={t('previousFile')} disabled={!prev}
            onClick={() => prev && onNavigate?.(prev)}
            className="grid size-11 place-items-center rounded-lg text-zinc-200 disabled:opacity-30 hover:bg-surface-3/40">
            <ChevronLeft className="w-5 h-5" />
          </button>
          <button type="button" aria-label={t('nextFile')} disabled={!next}
            onClick={() => next && onNavigate?.(next)}
            className="grid size-11 place-items-center rounded-lg text-zinc-200 disabled:opacity-30 hover:bg-surface-3/40">
            <ChevronRight className="w-5 h-5" />
          </button>
          <button type="button" aria-label={t('fileInfo')} aria-pressed={showInfo}
            onClick={() => setShowInfo((v) => !v)}
            className="grid size-11 place-items-center rounded-lg text-zinc-200 hover:bg-surface-3/40">
            <Info className="w-5 h-5" />
          </button>
          <button type="button" aria-label={t('download')} title={t('download')} onClick={handleDownload}
            className="bg-indigo-600 hover:bg-indigo-500 text-white px-3 sm:px-4 min-h-[44px] rounded-lg font-medium flex items-center gap-2">
            <Download className="w-4 h-4" />
            <span className="hidden sm:inline">{t('download')}</span>
          </button>
          <button type="button" aria-label={t('close')} onClick={handleClose}
            className="grid size-11 place-items-center rounded-lg text-zinc-200 hover:bg-surface-3/40">
            <X className="w-5 h-5" />
          </button>
        </div>
        {showInfo && (
          <div className="px-4 py-3 border-b border-border-subtle/40 shrink-0">{infoPanel}</div>
        )}
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col p-3 sm:p-4">
          {renderBody()}
        </div>
      </div>
    </div>
  );
}
