/**
 * Download service. Bytes come from POST /api/storage/download in
 * segments of at most 4 MB; access is enforced server-side.
 *
 * Large downloads stream to disk when the browser supports it:
 * 1. File System Access API (Chromium desktop) writes each segment
 *    straight to the chosen file.
 * 2. StreamSaver (service worker) streams through /mitm.html.
 * 3. Otherwise segments are collected into a Blob (memory-bound).
 * Preview uses the Blob path and is size-limited by the caller.
 */
import { supabase } from './supabaseClient';
import { tOutside } from '../preferences';

export const SEGMENT_BYTES = 4 * 1024 * 1024;
export const PREVIEW_MAX_BYTES = 32 * 1024 * 1024;

export interface TelegramChunkInfo {
  messageId: number;
  chunkSize: number;
  chunkIndex?: number;
}

export function parseParts(node: any): TelegramChunkInfo[] {
  if (!node) return [];
  const extract = (arr: any[]): TelegramChunkInfo[] =>
    Array.isArray(arr)
      ? arr
          .map((c: any, index: number) => ({
            messageId: Number(c.messageId || c.message_id || c.id || 0),
            chunkSize: Number(c.chunkSize || c.chunk_size || c.size || 0),
            chunkIndex: Number(c.partIndex ?? c.chunkIndex ?? c.chunk_index ?? index),
          }))
          .filter((c) => c.messageId > 0 || c.chunkSize > 0)
      : [];
  if (Array.isArray(node)) return extract(node);
  if (typeof node === 'string') {
    try { return parseParts(JSON.parse(node)); } catch { return []; }
  }
  for (const candidate of [node?.rawRef?.chunks, node?.raw_ref?.chunks, node?.chunks, node?.parts, node?.blocks]) {
    const result = extract(candidate);
    if (result.length) return result;
  }
  const single = Number(node?.messageId || node?.message_id || node?.telegramMessageId || 0);
  if (single > 0) return [{ messageId: single, chunkSize: Number(node?.size || node?.chunkSize || 0) }];
  return [];
}

export function saveBlobToDevice(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = fileName || 'downloaded_file';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);
}

type Progress = (progress: number, speedText?: string) => void;

export class DownloadService {
  private async authHeaders(): Promise<Record<string, string>> {
    const { data: { session } } = await supabase.auth.getSession();
    return session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};
  }

  /** One segment (offset/length) of a node. Length is capped server-side. */
  public async fetchSegment(
    nodeId: string,
    offset: number,
    length: number,
    headers?: Record<string, string>,
  ): Promise<{ buffer: ArrayBuffer; totalSize: number }> {
    const res = await fetch('/api/storage/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(headers || (await this.authHeaders())) },
      body: JSON.stringify({ nodeId, offset, length }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({} as any));
      throw new Error((err as any).error || tOutside('downloadSegmentFailed', { status: res.status }));
    }
    return {
      buffer: await res.arrayBuffer(),
      totalSize: Number(res.headers.get('X-Total-Size') || 0),
    };
  }

  /** Whole file as a Blob. Used for preview; callers enforce a size limit. */
  public async downloadNodeById(
    nodeId: string,
    totalSize: number,
    onProgress?: Progress,
    mimeType?: string,
  ): Promise<Blob> {
    if (totalSize === 0) {
      // Still ask the server once so access and existence are checked.
      await this.fetchSegment(nodeId, 0, 1);
      onProgress?.(1, 'Done');
      return new Blob([], mimeType ? { type: mimeType } : undefined);
    }
    const headers = await this.authHeaders();
    const parts: BlobPart[] = [];
    let offset = 0;
    let knownTotal = totalSize || 0;
    const started = Date.now();
    while (knownTotal === 0 || offset < knownTotal) {
      const { buffer, totalSize: reported } = await this.fetchSegment(nodeId, offset, SEGMENT_BYTES, headers);
      if (reported > 0) knownTotal = reported;
      if (!buffer.byteLength) break;
      parts.push(buffer);
      offset += buffer.byteLength;
      if (onProgress && knownTotal > 0) {
        const secs = Math.max(0.1, (Date.now() - started) / 1000);
        onProgress(Math.min(1, offset / knownTotal), `${(offset / secs / 1048576).toFixed(1)} MB/s`);
      }
      if (buffer.byteLength < SEGMENT_BYTES) break;
    }
    onProgress?.(1, 'Done');
    return new Blob(parts, mimeType ? { type: mimeType } : undefined);
  }

  /**
   * Stream a file to the user's device. Returns how it was saved, or
   * 'cancelled' when the user dismisses the save picker.
   */
  public async downloadNodeToDevice(
    nodeId: string,
    totalSize: number,
    fileName: string,
    onProgress?: Progress,
    mimeType?: string,
  ): Promise<'file-system' | 'stream-saver' | 'blob' | 'cancelled'> {
    // Ask for the destination first, while the click still counts as a
    // user gesture for the File System Access API.
    let writable: any = null;
    const picker = (window as any).showSaveFilePicker;
    if (typeof picker === 'function' && totalSize > 0) {
      try {
        const handle = await picker.call(window, { suggestedName: fileName });
        writable = await handle.createWritable();
      } catch (err: any) {
        if (err?.name === 'AbortError') return 'cancelled';
        writable = null; // fall through to the next method
      }
    }

    const headers = await this.authHeaders();
    const started = Date.now();
    let offset = 0;
    let knownTotal = totalSize || 0;
    const report = () => {
      if (onProgress && knownTotal > 0) {
        const secs = Math.max(0.1, (Date.now() - started) / 1000);
        onProgress(Math.min(1, offset / knownTotal), `${(offset / secs / 1048576).toFixed(1)} MB/s`);
      }
    };

    const streamSegments = async (write: (chunk: Uint8Array) => Promise<void>) => {
      while (knownTotal === 0 || offset < knownTotal) {
        const { buffer, totalSize: reported } = await this.fetchSegment(nodeId, offset, SEGMENT_BYTES, headers);
        if (reported > 0) knownTotal = reported;
        if (!buffer.byteLength) break;
        await write(new Uint8Array(buffer));
        offset += buffer.byteLength;
        report();
        if (buffer.byteLength < SEGMENT_BYTES) break;
      }
    };

    if (totalSize === 0) {
      await this.fetchSegment(nodeId, 0, 1, headers);
      saveBlobToDevice(new Blob([], mimeType ? { type: mimeType } : undefined), fileName);
      onProgress?.(1, 'Done');
      return 'blob';
    }

    if (writable) {
      try {
        await streamSegments(async (chunk) => { await writable.write(chunk); });
        await writable.close();
        onProgress?.(1, 'Done');
        return 'file-system';
      } catch (err) {
        try { await writable.abort(); } catch { /* ignore */ }
        throw err;
      }
    }

    if (window.isSecureContext && 'serviceWorker' in navigator) {
      try {
        const streamSaver = (await import('streamsaver')).default as any;
        streamSaver.mitm = '/mitm.html';
        const stream = streamSaver.createWriteStream(fileName, knownTotal ? { size: knownTotal } : undefined);
        const writer = stream.getWriter();
        try {
          await streamSegments(async (chunk) => { await writer.write(chunk); });
          await writer.close();
        } catch (err) {
          try { await writer.abort(err); } catch { /* ignore */ }
          throw err;
        }
        onProgress?.(1, 'Done');
        return 'stream-saver';
      } catch (err: any) {
        // Only fall back when nothing was written yet; a partial stream
        // must not silently restart as a Blob download.
        if (offset > 0) throw err;
        console.warn('[Download] StreamSaver unavailable, using Blob:', err?.message);
      }
    }

    const blob = await this.downloadNodeById(nodeId, totalSize, onProgress, mimeType);
    saveBlobToDevice(blob, fileName);
    return 'blob';
  }
}

export const downloadService = new DownloadService();
