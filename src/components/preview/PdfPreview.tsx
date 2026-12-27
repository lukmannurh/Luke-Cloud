import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, ZoomIn, ZoomOut, Loader2 } from 'lucide-react';
import { usePreferences } from '../../lib/preferences';

/**
 * PDF preview with page navigation and zoom (PDF.js, lazy-loaded).
 * Works on mobile: pages render to canvas at device resolution.
 * `url` is the Range-streaming preview URL, so large PDFs load
 * page by page instead of downloading whole.
 */
export function PdfPreview({ url, blob }: { url?: string; blob?: Blob }) {
  const { t } = usePreferences();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const docRef = useRef<any>(null);
  const renderTaskRef = useRef<any>(null);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const [pageInput, setPageInput] = useState('1');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true); setError(false);
        const pdfjs: any = await import('pdfjs-dist');
        const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const source = blob
          ? { data: await blob.arrayBuffer() }
          : { url, rangeChunkSize: 256 * 1024, disableAutoFetch: true, disableStream: false };
        const doc = await pdfjs.getDocument(source).promise;
        if (cancelled) { doc.destroy(); return; }
        docRef.current = doc;
        setTotal(doc.numPages);
        setPage(1); setPageInput('1');
      } catch (e) {
        console.error('[PdfPreview] load failed', e);
        if (!cancelled) setError(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel?.();
      docRef.current?.destroy?.();
      docRef.current = null;
    };
  }, [url, blob]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const doc = docRef.current;
      const canvas = canvasRef.current;
      if (!doc || !canvas || total === 0) return;
      try {
        const pdfPage = await doc.getPage(page);
        if (cancelled) return;
        const containerWidth = canvas.parentElement?.clientWidth || 360;
        const baseViewport = pdfPage.getViewport({ scale: 1 });
        const fitScale = Math.min(containerWidth / baseViewport.width, 2.5);
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = pdfPage.getViewport({ scale: fitScale * zoom * dpr });
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
        canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        renderTaskRef.current?.cancel?.();
        const task = pdfPage.render({ canvasContext: ctx, viewport });
        renderTaskRef.current = task;
        await task.promise;
      } catch (e: any) {
        if (e?.name !== 'RenderingCancelledException') {
          console.error('[PdfPreview] render failed', e);
          if (!cancelled) setError(true);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [page, zoom, total]);

  const goPage = (next: number) => {
    const clamped = Math.min(Math.max(1, next), Math.max(1, total));
    setPage(clamped);
    setPageInput(String(clamped));
  };

  if (error) {
    return <p className="text-sm text-rose-400 p-6 text-center">{t('previewFailedHint')}</p>;
  }
  return (
    <div className="flex flex-col h-full min-h-0">
      <div className="flex-1 overflow-auto bg-zinc-950/60 rounded-lg p-2 flex items-start justify-center">
        {loading && total === 0 ? (
          <div className="flex items-center gap-2 text-zinc-300 py-16">
            <Loader2 className="w-5 h-5 animate-spin" /> {t('loadingPreview')}
          </div>
        ) : (
          <canvas ref={canvasRef} className="shadow-xl bg-white max-w-none" aria-label={`${t('page')} ${page}`} />
        )}
      </div>
      <div className="flex items-center justify-center gap-2 pt-3 flex-wrap">
        <button type="button" aria-label={t('previousPage')} disabled={page <= 1}
          onClick={() => goPage(page - 1)}
          className="grid size-11 place-items-center rounded-lg border border-border-subtle/60 text-zinc-200 disabled:opacity-40 hover:bg-surface-3/40">
          <ChevronLeft className="w-5 h-5" />
        </button>
        <label className="flex items-center gap-2 text-sm text-zinc-300">
          {t('page')}
          <input
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/[^0-9]/g, ''))}
            onBlur={() => goPage(Number(pageInput) || 1)}
            onKeyDown={(e) => { if (e.key === 'Enter') goPage(Number(pageInput) || 1); }}
            inputMode="numeric" aria-label={t('page')}
            className="w-14 rounded-lg border border-border-subtle/60 bg-surface-2 px-2 py-2 text-center text-zinc-100 min-h-[44px]"
          />
          {t('ofPages', { count: total })}
        </label>
        <button type="button" aria-label={t('nextPage')} disabled={page >= total}
          onClick={() => goPage(page + 1)}
          className="grid size-11 place-items-center rounded-lg border border-border-subtle/60 text-zinc-200 disabled:opacity-40 hover:bg-surface-3/40">
          <ChevronRight className="w-5 h-5" />
        </button>
        <button type="button" aria-label={t('zoomOut')} disabled={zoom <= 0.5}
          onClick={() => setZoom((z) => Math.max(0.5, +(z - 0.25).toFixed(2)))}
          className="grid size-11 place-items-center rounded-lg border border-border-subtle/60 text-zinc-200 disabled:opacity-40 hover:bg-surface-3/40">
          <ZoomOut className="w-5 h-5" />
        </button>
        <span className="text-sm text-zinc-300 w-12 text-center">{Math.round(zoom * 100)}%</span>
        <button type="button" aria-label={t('zoomIn')} disabled={zoom >= 3}
          onClick={() => setZoom((z) => Math.min(3, +(z + 0.25).toFixed(2)))}
          className="grid size-11 place-items-center rounded-lg border border-border-subtle/60 text-zinc-200 disabled:opacity-40 hover:bg-surface-3/40">
          <ZoomIn className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}
