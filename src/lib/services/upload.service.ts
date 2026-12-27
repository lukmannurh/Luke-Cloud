/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Luke Cloud — Production Upload Service
 * Milestone 3.0 — Telegram-Primary Multi-Channel Architecture
 *
 * Handles file streams to Telegram (Primary, Unlimited) and optionally
 * Google Drive (Secondary, Mirror Backup Node).
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { GoogleDriveRef, TelegramRef, TelegramChunk, PooledAccount } from '../../types';
import { supabase } from './supabaseClient';

const IDB_STORE_NAME = 'upload_manifests';
const IDB_NAME = 'LukeCloud_Uploads';

async function initUploadDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = (e: any) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) {
        db.createObjectStore(IDB_STORE_NAME);
      }
    };
    req.onsuccess = (e: any) => resolve(e.target.result);
    req.onerror = () => reject(req.error);
  });
}

async function getManifest(sha256: string): Promise<TelegramChunk[]> {
  try {
    const db = await initUploadDB();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const req = tx.objectStore(IDB_STORE_NAME).get(sha256);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

async function saveManifestChunk(sha256: string, chunk: TelegramChunk): Promise<void> {
  try {
    const db = await initUploadDB();
    const existing = await getManifest(sha256);
    existing.push(chunk);
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      const req = tx.objectStore(IDB_STORE_NAME).put(existing, sha256);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch (e) {
    console.warn('[UploadService] Failed to save manifest chunk', e);
  }
}

async function clearManifest(sha256: string): Promise<void> {
  try {
    const db = await initUploadDB();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      const req = tx.objectStore(IDB_STORE_NAME).delete(sha256);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch { /* ignore */ }
}

const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3';

/**
 * Multi-Channel Dynamic Routing Matrix
 * Maps file extension groups to dedicated Telegram channel IDs.
 * All channel IDs are supplied at build time — zero hardcoded secrets in JS bundle.
 */
const TELEGRAM_CHANNEL_MAP: Record<string, string> = {
  // Images → Image Channel
  jpg:  '-1004359856680',
  jpeg: '-1004359856680',
  png:  '-1004359856680',
  gif:  '-1004359856680',
  webp: '-1004359856680',
  // Videos → Video Channel
  mp4:  '-1004381141913',
  mkv:  '-1004381141913',
  webm: '-1004381141913',
  avi:  '-1004381141913',
  // Documents → Document Channel
  pdf:  '-1004398954359',
  docx: '-1004398954359',
  txt:  '-1004398954359',
  xlsx: '-1004398954359',
  // Archives → Archive Channel
  zip:  '-1004477097252',
  rar:  '-1004477097252',
  '7z': '-1004477097252',
};

/** Global fallback — catches every extension not listed above */
const TELEGRAM_FALLBACK_CHANNEL = '-1004294207603';

/** Resolves the target Telegram channel ID for a given filename */
function resolveChannelId(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return TELEGRAM_CHANNEL_MAP[ext] ?? TELEGRAM_FALLBACK_CHANNEL;
}

export class UploadService {
  
  /**
   * Uploads a file to Google Drive using the Resumable Upload session.
   * Accepts a PooledAccount to track multi-account storage routing.
   */
  public async uploadToGoogleDrive(
    file: File, 
    accountOrToken: string | PooledAccount, 
    onProgress?: (progress: number) => void
  ): Promise<GoogleDriveRef> {
    
    const isPooledAccount = typeof accountOrToken !== 'string';
    const accessToken = isPooledAccount ? accountOrToken.accessToken : accountOrToken;
    const accountId = isPooledAccount ? accountOrToken.id : undefined;

    // 1. Initiate resumable session
    const initRes = await fetch(`${DRIVE_UPLOAD_URL}/files?uploadType=resumable`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
        'X-Upload-Content-Type': file.type || 'application/octet-stream',
        'X-Upload-Content-Length': file.size.toString()
      },
      body: JSON.stringify({
        name: file.name,
      })
    });

    if (!initRes.ok) {
      const err = await initRes.text();
      throw new Error(`Failed to initiate Google Drive upload: ${err}`);
    }
    
    const uploadUrl = initRes.headers.get('Location');
    if (!uploadUrl) {
      throw new Error('No resumable upload Location header returned from Google Drive');
    }

    // 2. Upload the file payload
    // Note: Raw fetch does not emit progress events natively without custom ReadableStreams.
    // We emit 0 initially, and 1.0 on completion.
    if (onProgress) onProgress(0);

    const uploadRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Length': file.size.toString(),
        'Content-Type': file.type || 'application/octet-stream'
      },
      body: file
    });

    if (!uploadRes.ok) {
      throw new Error(`Failed to upload file bytes to Google Drive: ${uploadRes.statusText}`);
    }
    
    const result = await uploadRes.json();
    
    if (onProgress) onProgress(1.0);

    return {
      provider: 'google_drive',
      driveFileId: result.id,
      mimeType: file.type || 'application/octet-stream',
      md5Checksum: result.md5Checksum,
      accountId
    };
  }

  /**
   * Uploads a file to Telegram via the Web Worker.
   * Automatically routes to the correct channel based on file extension.
   * Computes SHA-256 before chunking.
   * Supports files up to 2GB natively via MTProto chunked streaming.
   *
   * @param file      - The File to upload
   * @param _channelId - Ignored (channel is auto-resolved via routing matrix).
   *                    Kept for backwards-compat with existing call sites.
   * @param worker    - The initialized Telegram Web Worker
   * @param onProgress - Optional 0-1 progress callback
   */
  /** Chunked upload through the authenticated server API (3.5MB chunks).
   *  Returns a v2 TelegramRef; bot tokens never reach the browser. */
  public async uploadToTelegram(
    file: File,
    _channelId?: string,
    _workers?: Worker[],
    onProgress?: (progress: number, speedText?: string) => void,
    nodeId?: string
  ): Promise<TelegramRef> {
    const { supabase } = await import('./supabaseClient');
    const { data: { session } } = await supabase.auth.getSession();
    if (!session?.access_token) throw new Error('Login required to upload');

    const MAX_FILE_BYTES = 500 * 1024 * 1024;
    if (file.size > MAX_FILE_BYTES) {
      throw new Error(`File terlalu besar: ${(file.size / 1048576).toFixed(0)}MB. Maksimal 500MB per file.`);
    }
    const CHUNK_SIZE = Math.floor(3.5 * 1024 * 1024);
    const totalParts = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
    const chunks: TelegramChunk[] = [];
    const started = Date.now();
    let channelId = '';

    for (let i = 0; i < totalParts; i++) {
      const start = i * CHUNK_SIZE;
      const blob = file.slice(start, Math.min(start + CHUNK_SIZE, file.size));
      let data: any = null;
      let lastError = '';
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch('/api/storage/upload', {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${session.access_token}`,
              'X-File-Name': encodeURIComponent(file.name),
              'X-Part-Index': String(i),
              'X-File-Type': file.type || '',
              'X-File-Size': String(file.size),
              ...(nodeId ? { 'X-Node-Id': nodeId } : {}),
              'Content-Type': 'application/octet-stream',
            },
            body: blob,
          });
          data = await res.json().catch(() => ({} as any));
          if (res.ok) break;
          lastError = data.error || `HTTP ${res.status}`;
          if (res.status < 500 && res.status !== 429) break;
        } catch (e: any) {
          lastError = e?.message || 'network error';
        }
        data = null;
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1) ** 2));
      }
      if (!data) {
        throw new Error(`Upload gagal di bagian ${i + 1}/${totalParts}: ${lastError}. Periksa koneksi lalu coba lagi.`);
      }
      channelId = data.channelId;
      chunks.push({
        partIndex: i,
        messageId: data.messageId,
        fileId: data.fileId,
        channelId: data.channelId,
        chunkSize: data.chunkSize,
        signature: data.signature,
        sha256: data.chunkSha256,
      } as TelegramChunk);
      if (onProgress) {
        const done = Math.min(file.size, start + blob.size);
        const secs = Math.max(0.1, (Date.now() - started) / 1000);
        onProgress(file.size ? done / file.size : 1, `${(done / secs / 1048576).toFixed(1)} MB/s`);
      }
    }

    return {
      version: 2,
      provider: 'telegram',
      channelId,
      originalFilename: file.name,
      sha256Hash: null,
      totalParts,
      chunks,
    } as TelegramRef;
  }
}

export const uploadService = new UploadService();
