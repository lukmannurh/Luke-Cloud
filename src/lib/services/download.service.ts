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
import { openDecryption, encryptionOf, type DecryptionSession } from '../crypto';

export const SEGMENT_BYTES = 4 * 1024 * 1024;
/** Segments fetched in parallel; writes stay in file order. */
export const DOWNLOAD_CONCURRENCY = 3;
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
          .filter((c: any) => c && typeof c === 'object')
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
    shareToken?: string,
  ): Promise<{ buffer: ArrayBuffer; totalSize: number }> {
    const res = await fetch('/api/storage/download', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(headers || (await this.authHeaders())) },
      body: JSON.stringify({ nodeId, offset, length, shareToken }),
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
    shareToken?: string,
  ): Promise<Blob> {
    if (totalSize === 0) {
      // Still ask the server once so access and existence are checked.
      await this.fetchSegment(nodeId, 0, 1, undefined, shareToken);
      onProgress?.(1, 'Done');
      return new Blob([], mimeType ? { type: mimeType } : undefined);
    }
    const headers = await this.authHeaders();
    const parts: BlobPart[] = [];
    let offset = 0;
    let knownTotal = totalSize || 0;
    const started = Date.now();
    if (knownTotal > SEGMENT_BYTES) {
      const offsets: number[] = [];
      for (let o = 0; o < knownTotal; o += SEGMENT_BYTES) offsets.push(o);
      const buffers: ArrayBuffer[] = new Array(offsets.length);
      let cursor = 0;
      let done = 0;
      const worker = async () => {
        while (cursor < offsets.length) {
          const k = cursor;
          cursor += 1;
          const length = Math.min(SEGMENT_BYTES, knownTotal - offsets[k]);
          const { buffer } = await this.fetchSegment(nodeId, offsets[k], length, headers, shareToken);
          if (buffer.byteLength !== length) throw new Error(tOutside('downloadSegmentFailed', { status: 0 }));
          buffers[k] = buffer;
          done += buffer.byteLength;
          if (onProgress) {
            const secs = Math.max(0.1, (Date.now() - started) / 1000);
            onProgress(Math.min(1, done / knownTotal), `${(done / secs / 1048576).toFixed(1)} MB/s`);
          }
        }
      };
      await Promise.all(Array.from(
        { length: Math.min(DOWNLOAD_CONCURRENCY, offsets.length) }, worker));
      onProgress?.(1, 'Done');
      return new Blob(buffers, mimeType ? { type: mimeType } : undefined);
    }
    while (knownTotal === 0 || offset < knownTotal) {
      const { buffer, totalSize: reported } = await this.fetchSegment(nodeId, offset, SEGMENT_BYTES, headers, shareToken);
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
    shareToken?: string,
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
      if (knownTotal > SEGMENT_BYTES) {
        // Prefetch window: up to DOWNLOAD_CONCURRENCY segments in
        // flight, written strictly in order (memory ~12 MB).
        const offsets: number[] = [];
        for (let o = 0; o < knownTotal; o += SEGMENT_BYTES) offsets.push(o);
        const pending = new Map<number, Promise<ArrayBuffer>>();
        const launch = (k: number) => {
          if (k >= offsets.length || pending.has(k)) return;
          const length = Math.min(SEGMENT_BYTES, knownTotal - offsets[k]);
          pending.set(k, this.fetchSegment(nodeId, offsets[k], length, headers, shareToken)
            .then(({ buffer }) => {
              if (buffer.byteLength !== length) {
                throw new Error(tOutside('downloadSegmentFailed', { status: 0 }));
              }
              return buffer;
            }));
        };
        for (let k = 0; k < offsets.length; k++) {
          for (let w = 0; w < DOWNLOAD_CONCURRENCY; w++) launch(k + w);
          const buffer = await pending.get(k)!;
          pending.delete(k);
          await write(new Uint8Array(buffer));
          offset += buffer.byteLength;
          report();
        }
        return;
      }
      while (knownTotal === 0 || offset < knownTotal) {
        const { buffer, totalSize: reported } = await this.fetchSegment(nodeId, offset, SEGMENT_BYTES, headers, shareToken);
        if (reported > 0) knownTotal = reported;
        if (!buffer.byteLength) break;
        await write(new Uint8Array(buffer));
        offset += buffer.byteLength;
        report();
        if (buffer.byteLength < SEGMENT_BYTES) break;
      }
    };

    if (totalSize === 0) {
      await this.fetchSegment(nodeId, 0, 1, headers, shareToken);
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

    const blob = await this.downloadNodeById(nodeId, totalSize, onProgress, mimeType, shareToken);
    saveBlobToDevice(blob, fileName);
    return 'blob';
  }

  /** Short-lived signed URL for Range streaming preview. */
  public async previewStreamUrl(nodeId: string, shareToken?: string): Promise<string> {
    const res = await fetch('/api/storage/preview-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await this.authHeaders()) },
      body: JSON.stringify({ nodeId, shareToken }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({} as any));
      throw new Error((err as any).error || tOutside('previewFailed'));
    }
    const data = await res.json();
    return `/api/storage/stream?nodeId=${encodeURIComponent(nodeId)}&t=${encodeURIComponent(data.token)}`;
  }

  /** Decrypt an encrypted node into a Blob (preview; caller caps size). */
  public async downloadEncryptedBlob(
    node: any, passphrase: string, onProgress?: Progress, shareToken?: string,
  ): Promise<Blob> {
    const meta = encryptionOf(node);
    if (!meta) throw new Error('Not encrypted');
    const session = await openDecryption(passphrase, meta);
    const headers = await this.authHeaders();
    const parts: BlobPart[] = new Array(session.chunkCount);
    let cursor = 0;
    let done = 0;
    const worker = async () => {
      while (cursor < session.chunkCount) {
        const i = cursor;
        cursor += 1;
        const range = session.cipherRange(i);
        const { buffer } = await this.fetchSegment(node.id, range.offset, range.length, headers, shareToken);
        parts[i] = await session.decryptChunk(i, buffer);
        done += 1;
        onProgress?.(done / Math.max(1, session.chunkCount));
      }
    };
    await Promise.all(Array.from(
      { length: Math.min(DOWNLOAD_CONCURRENCY, Math.max(1, session.chunkCount)) }, worker));
    return new Blob(parts, { type: meta.originalMime || node.mimeType || 'application/octet-stream' });
  }

  /** Stream-decrypt an encrypted node to the device, chunk by chunk. */
  public async downloadEncryptedToDevice(
    node: any, passphrase: string, onProgress?: Progress, shareToken?: string,
  ): Promise<'file-system' | 'stream-saver' | 'blob' | 'cancelled'> {
    const meta = encryptionOf(node);
    if (!meta) throw new Error('Not encrypted');
    const session: DecryptionSession = await openDecryption(passphrase, meta);
    const headers = await this.authHeaders();
    const writePlain = async (write: (chunk: Uint8Array) => Promise<void>) => {
      const pending = new Map<number, Promise<ArrayBuffer>>();
      const launch = (i: number) => {
        if (i >= session.chunkCount || pending.has(i)) return;
        const range = session.cipherRange(i);
        pending.set(i, this.fetchSegment(node.id, range.offset, range.length, headers, shareToken)
          .then(({ buffer }) => session.decryptChunk(i, buffer)));
      };
      for (let i = 0; i < session.chunkCount; i++) {
        for (let w = 0; w < DOWNLOAD_CONCURRENCY; w++) launch(i + w);
        const plain = await pending.get(i)!;
        pending.delete(i);
        await write(new Uint8Array(plain));
        onProgress?.((i + 1) / Math.max(1, session.chunkCount));
      }
    };
    const picker = (window as any).showSaveFilePicker;
    if (typeof picker === 'function' && meta.originalSize > 0) {
      try {
        const handle = await picker.call(window, { suggestedName: node.name });
        const writable = await handle.createWritable();
        try {
          await writePlain(async (c) => { await writable.write(c); });
          await writable.close();
          return 'file-system';
        } catch (err) {
          try { await writable.abort(); } catch { /* ignore */ }
          throw err;
        }
      } catch (err: any) {
        if (err?.name === 'AbortError') return 'cancelled';
        if (err?.message === 'WRONG_PASSPHRASE' || err?.message === 'DECRYPT_FAILED') throw err;
      }
    }
    if (window.isSecureContext && 'serviceWorker' in navigator && meta.originalSize > 0) {
      try {
        const streamSaver = (await import('streamsaver')).default as any;
        streamSaver.mitm = '/mitm.html';
        const stream = streamSaver.createWriteStream(node.name, { size: meta.originalSize });
        const writer = stream.getWriter();
        try {
          await writePlain(async (c) => { await writer.write(c); });
          await writer.close();
          return 'stream-saver';
        } catch (err) {
          try { await writer.abort(err); } catch { /* ignore */ }
          throw err;
        }
      } catch (err: any) {
        if (err?.message === 'WRONG_PASSPHRASE' || err?.message === 'DECRYPT_FAILED') throw err;
        console.warn('[Download] StreamSaver unavailable, using Blob:', err?.message);
      }
    }
    const blob = await this.downloadEncryptedBlob(node, passphrase, onProgress, shareToken);
    saveBlobToDevice(blob, node.name);
    return 'blob';
  }
}

export const downloadService = new DownloadService();
