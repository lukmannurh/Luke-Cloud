/**
 * Download service. Bytes come from POST /api/storage/download in
 * segments of at most 4 MB; access is enforced server-side.
 *
 * Downloads go straight to the browser's default download folder
 * (no save-location picker). Large downloads stream to disk via
 * StreamSaver (service worker, /mitm.html) when available;
 * otherwise segments are collected into a Blob (memory-bound).
 * Preview uses the Blob path and is size-limited by the caller.
 */
import { supabase } from './supabaseClient';
import { tOutside } from '../preferences';
import { openDecryption, encryptionOf, type DecryptionSession } from '../crypto';
import { fetchWithTimeout, isNetworkError } from '../robust';

export const SEGMENT_BYTES = 4 * 1024 * 1024;
/**
 * Segments fetched in parallel; writes stay in file order. 4 keeps
 * the prefetch window at ~16 MB (4 x 4 MB segments) — still safe on
 * low-RAM phones — while filling the pipe better than 3 on a fast
 * connection. Segment retries keep their backoff; 429/5xx retry,
 * other 4xx fail fast (see fetchSegment).
 */
export const DOWNLOAD_CONCURRENCY = 4;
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
    _headers?: Record<string, string>,
    shareToken?: string,
  ): Promise<{ buffer: ArrayBuffer; totalSize: number }> {
    // Retry transient failures (dropped connection, 429, 5xx) with
    // backoff and a hard deadline per attempt, so one-bar signal
    // recovers instead of failing or hanging the whole download.
    let lastError: Error | null = null;
    // Fresh Authorization per segment (getSession is a local read):
    // a long download must not die when the JWT captured at the
    // start expires. The caller's headers are only a fallback.
    let currentHeaders: Record<string, string> | undefined;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const res = await fetchWithTimeout('/api/storage/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...(currentHeaders || (await this.authHeaders())) },
          body: JSON.stringify({ nodeId, offset, length, shareToken }),
        }, 120_000);
        if (res.status === 401 && attempt < 3) {
          // JWT expired mid-download: refresh once per attempt and
          // retry this segment with a fresh Authorization header.
          await supabase.auth.refreshSession().catch(() => {});
          currentHeaders = await this.authHeaders();
          continue;
        }
        if (res.ok) {
          return {
            buffer: await res.arrayBuffer(),
            totalSize: Number(res.headers.get('X-Total-Size') || 0),
          };
        }
        const err = await res.json().catch(() => ({} as any));
        lastError = new Error((err as any).error || tOutside('downloadSegmentFailed', { status: res.status }));
        if (res.status !== 429 && res.status < 500) throw lastError;
      } catch (err: any) {
        if (lastError && err === lastError) throw err;
        lastError = isNetworkError(err) ? new Error(tOutside('networkError')) : err;
      }
      if (attempt < 3) {
        await new Promise((r) => setTimeout(r, 1000 * (attempt + 1) ** 2 + Math.random() * 500));
      }
    }
    throw lastError || new Error(tOutside('downloadSegmentFailed', { status: 0 }));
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
        // flight, written strictly in order (memory ~16 MB).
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
    let res = await fetchWithTimeout('/api/storage/preview-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(await this.authHeaders()) },
      body: JSON.stringify({ nodeId, shareToken }),
    }, 30_000);
    if (res.status === 401) {
      await supabase.auth.refreshSession().catch(() => {});
      res = await fetchWithTimeout('/api/storage/preview-token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await this.authHeaders()) },
        body: JSON.stringify({ nodeId, shareToken }),
      }, 30_000);
    }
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
    let writtenBytes = 0;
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
        writtenBytes += plain.byteLength;
        onProgress?.((i + 1) / Math.max(1, session.chunkCount));
      }
    };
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
        // Bytes already reached the device: a whole-file Blob
        // restart would save a second, duplicate download.
        if (writtenBytes > 0) throw err;
        console.warn('[Download] StreamSaver unavailable, using Blob:', err?.message);
      }
    }
    const blob = await this.downloadEncryptedBlob(node, passphrase, onProgress, shareToken);
    saveBlobToDevice(blob, node.name);
    return 'blob';
  }
}

export const downloadService = new DownloadService();
