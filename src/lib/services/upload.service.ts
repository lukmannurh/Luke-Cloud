/**
 * Upload service. Files are split into 3.5 MB chunks and sent to
 * POST /api/storage/upload, which stores each chunk as a Telegram
 * document through the bot pool. Maximum 500 MB per file.
 * A 0-byte file uploads no chunks and is stored as an empty node.
 */
import type { TelegramChunk, TelegramRef } from '../../types';
import { supabase } from './supabaseClient';
import { formatSize, currentLanguage, tOutside } from '../preferences';
import { createEncryption, cipherSizeFor, ENC_CHUNK_PLAIN } from '../crypto';

export const MAX_FILE_BYTES = 500 * 1024 * 1024;
export const CHUNK_BYTES = Math.floor(3.5 * 1024 * 1024);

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

    const encryption = passphrase
      ? await createEncryption(passphrase, file.size, file.type || 'application/octet-stream')
      : null;
    const plainChunk = encryption ? ENC_CHUNK_PLAIN : CHUNK_BYTES;
    const totalParts = Math.ceil(file.size / plainChunk);
    const chunks: TelegramChunk[] = [];
    const started = Date.now();
    let channelId = '';

    for (let i = 0; i < totalParts; i++) {
      const start = i * plainChunk;
      const plainSlice = file.slice(start, Math.min(start + plainChunk, file.size));
      const blob: Blob = encryption
        ? new Blob([await encryption.encryptChunk(i, await plainSlice.arrayBuffer())])
        : plainSlice;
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
              'X-File-Size': String(encryption ? cipherSizeFor(file.size) : file.size),
              ...(nodeId ? { 'X-Node-Id': nodeId } : {}),
              'Content-Type': 'application/octet-stream',
            },
            body: blob,
          });
          data = await res.json().catch(() => ({} as any));
          if (res.ok) break;
          lastError = data.error || `HTTP ${res.status}`;
          data = null;
          if (res.status < 500 && res.status !== 429) break;
        } catch (err: any) {
          lastError = err?.message || 'network error';
          data = null;
        }
        if (attempt < 2) await new Promise((r) => setTimeout(r, 1000 * (attempt + 1) ** 2));
      }
      if (!data) {
        throw new Error(tOutside('uploadPartFailed', { part: i + 1, total: totalParts, error: lastError }));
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
      });
      if (onProgress) {
        const done = Math.min(file.size, start + plainSlice.size);
        const secs = Math.max(0.1, (Date.now() - started) / 1000);
        onProgress(done / file.size, `${(done / secs / 1048576).toFixed(1)} MB/s`);
      }
    }

    return {
      version: 2, provider: 'telegram', channelId,
      originalFilename: file.name, sha256Hash: null,
      totalParts, chunks,
      ...(encryption ? { encryption: encryption.meta } : {}),
    } as TelegramRef;
  }
}

export const uploadService = new UploadService();
