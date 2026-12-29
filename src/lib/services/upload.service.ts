/**
 * Upload service. Files are split into 3.5 MB chunks and sent to
 * POST /api/storage/upload, which stores each chunk as a Telegram
 * document through the bot pool. Maximum 1.8 GB per file
 * (527 chunks). A 0-byte file uploads no chunks and is stored as
 * an empty node.
 *
 * Throughput: up to UPLOAD_CONCURRENCY chunk requests run in
 * parallel across ALL files being uploaded (a shared semaphore),
 * so one large file uses the bot pool while several files together
 * never exceed that many concurrent chunk uploads. 4 matches the
 * server bot pool's per-bot in-flight cap spread over 6 bots and
 * stays gentle on a phone uplink; each chunk still retries with
 * backoff and honours the server's Retry-After on 429.
 *
 * Resume: completed chunk references are kept in localStorage,
 * keyed by file fingerprint (name + size + lastModified +
 * encryption flag). Re-selecting the same file after a failure,
 * reload, or closed tab reuses the same node id and skips chunks
 * already stored; only the missing chunks are sent. The session
 * expires after 7 days. For encrypted files the (wrapped-key)
 * encryption metadata is stored too, so the same passphrase
 * resumes the same ciphertext; the passphrase itself is never
 * stored. Chunks of a session that is never resumed stay in
 * Telegram storage unreferenced, as with any failed upload.
 */
import type { TelegramChunk, TelegramRef } from '../../types';
import { supabase } from './supabaseClient';
import { formatSize, currentLanguage, tOutside } from '../preferences';
import { createEncryption, resumeEncryption, cipherSizeFor, ENC_CHUNK_PLAIN, type EncryptionMeta } from '../crypto';
import { isNetworkError } from '../robust';

export const MAX_FILE_BYTES = Math.floor(1.8 * 1024 * 1024 * 1024);
export const CHUNK_BYTES = Math.floor(3.5 * 1024 * 1024);
/** Parallel chunk uploads across all files (shared semaphore). */
export const UPLOAD_CONCURRENCY = 4;

const RESUME_PREFIX = 'luke-cloud-upload-resume:';
const RESUME_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface ResumeSession {
  nodeId: string;
  totalParts: number;
  chunks: Record<string, TelegramChunk>;
  encryption: EncryptionMeta | null;
  updatedAt: number;
}

function resumeKey(file: File, encrypted: boolean): string {
  return RESUME_PREFIX + [file.name, file.size, file.lastModified, encrypted ? 'enc' : 'plain'].join('|');
}

function loadResume(key: string, totalParts: number): ResumeSession | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const session = JSON.parse(raw) as ResumeSession;
    if (!session.nodeId || session.totalParts !== totalParts ||
        Date.now() - session.updatedAt > RESUME_TTL_MS) {
      localStorage.removeItem(key);
      return null;
    }
    return session;
  } catch {
    return null;
  }
}

function saveResume(key: string, session: ResumeSession) {
  try {
    session.updatedAt = Date.now();
    localStorage.setItem(key, JSON.stringify(session));
  } catch { /* storage full/unavailable: resume is best effort */ }
}

/** Shared chunk-upload semaphore (see header). */
let inFlight = 0;
const waiters: Array<() => void> = [];
async function acquireSlot(): Promise<void> {
  if (inFlight < UPLOAD_CONCURRENCY) { inFlight += 1; return; }
  await new Promise<void>((resolve) => waiters.push(resolve));
  inFlight += 1;
}
function releaseSlot() {
  inFlight -= 1;
  waiters.shift()?.();
}

interface ChunkResponse { status: number; data: any; retryAfter: string | null }

/** POST one chunk via XMLHttpRequest so sent bytes are reported
 *  live (fetch has no upload progress), with a hard deadline. */
function postChunk(
  headers: Record<string, string>,
  body: Blob,
  onSent: (bytes: number) => void,
): Promise<ChunkResponse> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/storage/upload');
    xhr.timeout = 180_000;
    for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onSent(e.loaded); };
    xhr.onload = () => {
      let data: any = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* handled by caller */ }
      resolve({ status: xhr.status, data, retryAfter: xhr.getResponseHeader('Retry-After') });
    };
    xhr.onerror = () => reject(new Error('network error'));
    xhr.ontimeout = () => reject(new Error('timeout'));
    xhr.onabort = () => reject(new Error('timeout'));
    xhr.send(body);
  });
}

export class UploadService {
  public async uploadToTelegram(
    file: File,
    onProgress?: (progress: number, speedText?: string) => void,
    nodeId?: string,
    passphrase?: string,
  ): Promise<TelegramRef> {
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(tOutside('fileTooLarge', { size: formatSize(file.size, currentLanguage()) }));
    }
    if (file.size === 0) {
      onProgress?.(1, tOutside('complete'));
      const emptyEnc = passphrase
        ? (await createEncryption(passphrase, 0, file.type || 'application/octet-stream')).meta
        : null;
      return {
        version: 2, provider: 'telegram', channelId: '',
        originalFilename: file.name, sha256Hash: null,
        totalParts: 0, chunks: [], empty: true,
        ...(emptyEnc ? { encryption: emptyEnc } : {}),
      } as TelegramRef;
    }
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error(tOutside('loginRequiredUpload'));
    // A 1.8 GB upload outlives one JWT (~1 h): the token is re-read
    // per chunk attempt, and a 401 refreshes the session once and
    // retries instead of failing the whole upload.
    const freshToken = async (): Promise<string> => {
      const { data } = await supabase.auth.getSession();
      return data.session?.access_token || session.access_token;
    };

    const plainChunk = passphrase ? ENC_CHUNK_PLAIN : CHUNK_BYTES;
    const totalParts = Math.ceil(file.size / plainChunk);
    const key = resumeKey(file, !!passphrase);
    const resumed = loadResume(key, totalParts);
    const effectiveNodeId = resumed?.nodeId || nodeId;

    const encryption = passphrase
      ? (resumed?.encryption
          ? await resumeEncryption(passphrase, resumed.encryption)
          : await createEncryption(passphrase, file.size, file.type || 'application/octet-stream'))
      : null;

    const resume: ResumeSession = resumed || {
      nodeId: effectiveNodeId || crypto.randomUUID(),
      totalParts,
      chunks: {},
      encryption: encryption?.meta || null,
      updatedAt: Date.now(),
    };
    if (encryption && !resume.encryption) resume.encryption = encryption.meta;
    saveResume(key, resume);

    const chunks: TelegramChunk[] = new Array(totalParts);
    let doneBytes = 0;
    // Bytes of chunks currently on the wire, so the percentage
    // moves continuously instead of jumping chunk by chunk
    // (a one-chunk file used to sit at 0% then finish).
    const inFlightBytes = new Map<number, number>();
    for (const [index, chunk] of Object.entries(resume.chunks)) {
      const i = Number(index);
      if (i >= 0 && i < totalParts && chunk?.messageId) {
        chunks[i] = chunk;
        doneBytes += Math.min(plainChunk, file.size - i * plainChunk);
      }
    }
    const started = Date.now();
    const report = () => {
      if (!onProgress) return;
      let sent = doneBytes;
      for (const bytes of inFlightBytes.values()) sent += bytes;
      sent = Math.min(file.size, sent);
      const secs = Math.max(0.1, (Date.now() - started) / 1000);
      onProgress(Math.min(1, sent / file.size),
        `${(sent / secs / 1048576).toFixed(1)} MB/s`);
    };
    if (doneBytes > 0) report();

    // NB: chunks is sparse; Array.map skips holes, so build the
    // missing list with an explicit loop.
    const missing: number[] = [];
    for (let i = 0; i < totalParts; i++) {
      if (!chunks[i]) missing.push(i);
    }
    let cursor = 0;
    let failure: Error | null = null;

    const uploadChunk = async (i: number): Promise<void> => {
      const start = i * plainChunk;
      const plainSlice = file.slice(start, Math.min(start + plainChunk, file.size));
      const blob: Blob = encryption
        ? new Blob([await encryption.encryptChunk(i, await plainSlice.arrayBuffer())])
        : plainSlice;
      let data: any = null;
      let lastError = '';
      for (let attempt = 0; attempt < 4 && !failure; attempt++) {
        let retryAfterMs = 0;
        try {
          await acquireSlot();
          try {
            // Hard deadline per chunk: airplane mode / one-bar
            // signal must fail and retry, never hang forever.
            const plainSize = plainSlice.size;
            const res = await postChunk({
              Authorization: `Bearer ${await freshToken()}`,
              'X-File-Name': encodeURIComponent(file.name),
              'X-Part-Index': String(i),
              'X-Total-Parts': String(totalParts),
              'X-File-Type': file.type || '',
              'X-File-Size': String(encryption ? cipherSizeFor(file.size) : file.size),
              ...(resume.nodeId ? { 'X-Node-Id': resume.nodeId } : {}),
              'Content-Type': 'application/octet-stream',
            }, blob, (sentBytes) => {
              // Scale ciphertext progress back to plaintext bytes.
              const ratio = blob.size > 0 ? Math.min(1, sentBytes / blob.size) : 0;
              inFlightBytes.set(i, Math.round(plainSize * ratio));
              report();
            });
            data = res.data;
            // A 200 with an empty/null/malformed body (proxy or
            // function hiccup) must retry, never crash reading
            // fields of null and never surface a raw TypeError.
            if (res.status >= 200 && res.status < 300 && data && Number(data.messageId) > 0 && data.fileId && data.channelId) break;
            if (res.status >= 200 && res.status < 300) {
              lastError = 'empty storage response';
              data = null;
              continue;
            }
            lastError = data?.error || `HTTP ${res.status}`;
            data = null;
            if (res.status === 401) {
              await supabase.auth.refreshSession().catch(() => {});
              retryAfterMs = 500;
            } else if (res.status === 429) {
              retryAfterMs = Math.min(30, Math.max(1,
                Number(res.retryAfter || 2))) * 1000;
            } else if (res.status < 500) {
              break;
            }
          } finally {
            releaseSlot();
          }
        } catch (err: any) {
          lastError = isNetworkError(err)
            ? tOutside('networkError')
            : (err?.message || tOutside('networkError'));
          data = null;
        }
        if (attempt < 3 && !failure) {
          const backoff = retryAfterMs || 1000 * (attempt + 1) ** 2;
          await new Promise((r) => setTimeout(r, backoff + Math.random() * 500));
        }
      }
      inFlightBytes.delete(i);
      if (!data) {
        report();
        throw new Error(tOutside('uploadPartFailed', { part: i + 1, total: totalParts, error: lastError }));
      }
      const chunk: TelegramChunk = {
        partIndex: i,
        messageId: data.messageId,
        fileId: data.fileId,
        channelId: data.channelId,
        chunkSize: data.chunkSize,
        signature: data.signature,
        sha256: data.chunkSha256,
      };
      chunks[i] = chunk;
      resume.chunks[String(i)] = chunk;
      saveResume(key, resume);
      doneBytes += plainSlice.size;
      report();
    };

    const worker = async (): Promise<void> => {
      while (!failure && cursor < missing.length) {
        const i = missing[cursor];
        cursor += 1;
        try {
          await uploadChunk(i);
        } catch (err: any) {
          failure = failure || err;
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(UPLOAD_CONCURRENCY, missing.length) }, worker),
    );
    if (failure) throw failure;

    try { localStorage.removeItem(key); } catch { /* ignore */ }
    return {
      version: 2, provider: 'telegram',
      channelId: chunks[0]?.channelId || '',
      nodeId: resume.nodeId,
      originalFilename: file.name, sha256Hash: null,
      totalParts, chunks,
      ...(encryption ? { encryption: encryption.meta } : {}),
    } as TelegramRef;
  }
}

export const uploadService = new UploadService();
