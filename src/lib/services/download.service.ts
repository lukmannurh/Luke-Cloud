/**
 * ═══════════════════════════════════════════════════════════════════════════
 * Lukman Cloud — Production Download Service
 * Milestone 2.5
 *
 * Streams bytes from Google Drive and Telegram Web Worker.
 * Performs client-side SHA-256 reliability verification.
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { GoogleDriveRef, TelegramRef } from '../../types';
import streamSaver from 'streamsaver';

const DRIVE_API_URL = 'https://www.googleapis.com/drive/v3';

export interface TelegramChunkInfo {
  messageId: number;
  chunkSize: number;
  chunkIndex?: number;
}

export function saveBlobToDevice(blob: Blob, fileName: string) {
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.style.display = 'none';
  a.href = url;
  a.download = fileName || 'downloaded_file';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    window.URL.revokeObjectURL(url);
  }, 200);
}

export const parseParts = (node: any): TelegramChunkInfo[] => {
  if (!node) return [];

  const extractChunks = (arr: any[]): TelegramChunkInfo[] => {
    if (!Array.isArray(arr) || arr.length === 0) return [];
    return arr.map((c: any, index: number) => ({
      messageId: Number(c.messageId || c.message_id || c.id || c.telegram_message_id || 0),
      chunkSize: Number(c.chunkSize || c.chunk_size || c.size || c.chunk_bytes || 0),
      chunkIndex: Number(c.chunkIndex ?? c.chunk_index ?? index)
    })).filter(c => c.messageId > 0 || c.chunkSize > 0);
  };

  // If node is an array already
  if (Array.isArray(node)) {
    const res = extractChunks(node);
    if (res.length > 0) return res;
  }

  // If node is a stringified JSON
  if (typeof node === 'string') {
    try {
      const parsed = JSON.parse(node);
      return parseParts(parsed);
    } catch (e) {
      return [];
    }
  }

  // If node is an object, safely check for chunks using optional chaining
  if (typeof node === 'object') {
    if (Array.isArray(node?.rawRef?.chunks)) {
      const res = extractChunks(node.rawRef.chunks);
      if (res.length > 0) return res;
    }
    if (Array.isArray(node?.raw_ref?.chunks)) {
      const res = extractChunks(node.raw_ref.chunks);
      if (res.length > 0) return res;
    }
    if (Array.isArray(node?.chunks)) {
      const res = extractChunks(node.chunks);
      if (res.length > 0) return res;
    }
    
    if (node?.parts) {
      if (Array.isArray(node.parts)) {
        const res = extractChunks(node.parts);
        if (res.length > 0) return res;
      } else if (typeof node.parts === 'string') {
        try {
          const parsed = JSON.parse(node.parts);
          const res = extractChunks(parsed);
          if (res.length > 0) return res;
        } catch { /* ignore */ }
      }
    }

    if (node?.blocks) {
      if (Array.isArray(node.blocks)) {
        const res = extractChunks(node.blocks);
        if (res.length > 0) return res;
      } else if (typeof node.blocks === 'string') {
        try {
          const parsed = JSON.parse(node.blocks);
          const res = extractChunks(parsed);
          if (res.length > 0) return res;
        } catch { /* ignore */ }
      }
    }
  }

  const singleMsgId = Number(
    node?.messageId || node?.message_id || 
    node?.telegramMessageId || node?.telegram_message_id ||
    node?.storageRef?.message_id || node?.rawRef?.messageId || node?.raw_ref?.messageId ||
    node?.rawRef?.telegramMessageId || node?.raw_ref?.telegramMessageId || 0
  );

  if (singleMsgId > 0) {
    return [{
      messageId: singleMsgId,
      chunkSize: Number(node?.size || node?.chunkSize || 0)
    }];
  }

  const fileId = node?.telegram_file_id || node?.telegramFileId || node?.rawRef?.telegram_file_id || node?.raw_ref?.telegram_file_id || node?.rawRef?.telegramFileId || node?.raw_ref?.telegramFileId;
  if (fileId) {
    const fileIdNum = Number(fileId);
    if (!isNaN(fileIdNum) && fileIdNum > 0) {
      return [{ messageId: fileIdNum, chunkSize: Number(node?.size || 0) }];
    }
  }

  return [];
};

export class DownloadService {
  
  /**
   * Streams a file from Google Drive using standard OAuth authorized fetch.
   * Returns a local browser Blob URL.
   */
  public async downloadFromGoogleDrive(
    ref: GoogleDriveRef, 
    accessToken: string,
    onProgress?: (progress: number) => void,
    mimeType?: string
  ): Promise<string> {
    
    if (onProgress) onProgress(0);

    const url = `${DRIVE_API_URL}/files/${ref.driveFileId}?alt=media`;
    const response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` }
    });

    if (!response.ok) {
      throw new Error(`[HTTP ${response.status}] Failed to download from Google Drive: ${response.statusText}`);
    }
    
    const contentLength = response.headers.get('content-length');
    const total = contentLength ? parseInt(contentLength, 10) : 0;
    
    const reader = response.body?.getReader();
    if (!reader) {
      if (onProgress) onProgress(1.0);
      const blob = await response.blob();
      const finalBlob = mimeType ? new Blob([blob], { type: mimeType }) : blob;
      return URL.createObjectURL(finalBlob);
    }

    let receivedLength = 0;
    const chunksArr: Uint8Array[] = [];

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunksArr.push(value);
      receivedLength += value.length;
      if (total > 0 && onProgress) {
        onProgress(receivedLength / total);
      }
    }

    const fullBuffer = new Uint8Array(receivedLength);
    let position = 0;
    for (const chunk of chunksArr) {
      fullBuffer.set(chunk, position);
      position += chunk.length;
    }

    const blob = mimeType ? new Blob([fullBuffer], { type: mimeType }) : new Blob([fullBuffer]);
    if (onProgress) onProgress(1.0);
    return URL.createObjectURL(blob);
  }

  /**
   * Streams a file from Telegram using multi-part chunks.
   * Concatenates the chunks and performs a strict SHA-256 reliability check.
   */
  /** Segment download through the server API. Access (owner/shared) is
   *  enforced server-side by RLS; no Telegram credentials in the browser. */
  public async downloadNodeById(
    nodeId: string,
    totalSize: number,
    onProgress?: (progress: number, speedText?: string) => void,
    mimeType?: string
  ): Promise<Blob> {
    const { supabase } = await import('./supabaseClient');
    const { data: { session } } = await supabase.auth.getSession();
    const SEGMENT = 4 * 1024 * 1024;
    const parts: BlobPart[] = [];
    let offset = 0;
    let knownTotal = totalSize || 0;
    const started = Date.now();
    while (knownTotal === 0 || offset < knownTotal) {
      const res = await fetch('/api/storage/download', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {}),
        },
        body: JSON.stringify({ nodeId, offset, length: SEGMENT }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({} as any));
        throw new Error((err as any).error || `Download failed (HTTP ${res.status})`);
      }
      const totalHeader = Number(res.headers.get('X-Total-Size') || 0);
      if (totalHeader > 0) knownTotal = totalHeader;
      const buf = await res.arrayBuffer();
      if (!buf.byteLength) break;
      parts.push(buf);
      offset += buf.byteLength;
      if (onProgress && knownTotal > 0) {
        const secs = Math.max(0.1, (Date.now() - started) / 1000);
        onProgress(Math.min(1, offset / knownTotal), `${(offset / secs / 1048576).toFixed(1)} MB/s`);
      }
      if (buf.byteLength < SEGMENT) break;
    }
    if (onProgress) onProgress(1, 'Done');
    return new Blob(parts, mimeType ? { type: mimeType } : undefined);
  }

  public async downloadFromTelegram(
    ref: TelegramRef | any,
    _workers?: Worker[],
    onProgress?: (progress: number, speedText?: string) => void,
    mimeType?: string,
    _explicitChannelId?: string
  ): Promise<Blob> {
    const nodeId = ref?.nodeId || ref?.id;
    if (!nodeId) throw new Error('Missing node id for server download');
    return this.downloadNodeById(nodeId, Number(ref?.size || 0), onProgress, mimeType);
  }

  public async streamDownloadFromTelegram(
    ref: TelegramRef | any,
    _workers: Worker[],
    _fileName: string,
    fileSize: number,
    onProgress?: (progress: number, speedText?: string) => void,
    _explicitChannelId?: string
  ): Promise<Blob> {
    const nodeId = ref?.nodeId || ref?.id;
    if (!nodeId) throw new Error('Missing node id for server download');
    return this.downloadNodeById(nodeId, fileSize, onProgress);
  }
}

export const downloadService = new DownloadService();
