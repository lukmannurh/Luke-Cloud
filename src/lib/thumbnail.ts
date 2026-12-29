/**
 * Grid thumbnails, RAM-light by design.
 *
 * Only small, plain (unencrypted) images get a real thumbnail. The
 * original (at most THUMBNAIL_MAX_BYTES) is fetched once, decoded
 * straight to a small bitmap with createImageBitmap's resize, drawn
 * to a canvas and kept as a tiny object URL; the full-size blob and
 * bitmap are released immediately, so a grid of 60 cards holds 60
 * small JPEGs (~tens of KB each), never 60 full photos. Fetches run
 * through a shared limiter so scrolling a big folder cannot fire 60
 * downloads at once. Anything else (video, audio, big image,
 * encrypted, undecodable) keeps its icon; video gets a play overlay.
 * No server-side thumbnail exists (Telegram stores chunks, not
 * previews), so this is deliberately client-only and size-capped.
 */
import type { VFSNode } from '../types';
import { fileExtension } from './file-categories';
import { encryptionOf, effectiveSize } from './crypto';

export const THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024;
export const THUMBNAIL_MAX_EDGE = 384;
export const THUMBNAIL_CONCURRENCY = 3;

/** Formats every modern browser can decode from a Blob. SVG/HEIC/TIFF
 *  stay icons: SVG is a document, HEIC/TIFF decode support is patchy. */
const DECODABLE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'avif'];

export function thumbnailEligible(node: VFSNode): boolean {
  if (node.type !== 'file') return false;
  if (encryptionOf(node)) return false; // no passphrase prompt in the grid
  const size = effectiveSize(node);
  if (!size || size > THUMBNAIL_MAX_BYTES) return false;
  const mime = (node.mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) {
    return !/svg|heic|heif|tiff/.test(mime);
  }
  return DECODABLE_EXT.includes(fileExtension(node.name));
}

/** Shared fetch limiter (same semaphore shape as the upload service). */
export class ConcurrencyLimiter {
  private inFlight = 0;
  private waiters: Array<() => void> = [];
  constructor(private readonly limit: number) {}
  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.inFlight >= this.limit) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.inFlight += 1;
    try {
      return await task();
    } finally {
      this.inFlight -= 1;
      this.waiters.shift()?.();
    }
  }
  get active(): number { return this.inFlight; }
  get queued(): number { return this.waiters.length; }
}

export const thumbnailLimiter = new ConcurrencyLimiter(THUMBNAIL_CONCURRENCY);

/** Fit (w,h) inside maxEdge, preserving aspect; never upscale. */
export function thumbnailSize(
  width: number, height: number, maxEdge = THUMBNAIL_MAX_EDGE,
): { width: number; height: number } {
  if (!width || !height) return { width: maxEdge, height: maxEdge };
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

/**
 * Decode an image Blob down to a small object URL. Returns null when
 * the browser cannot decode/resize it (caller falls back to the icon).
 * The caller owns the URL and must revoke it.
 */
export async function makeThumbnailUrl(blob: Blob): Promise<string | null> {
  try {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(blob, {
        resizeWidth: THUMBNAIL_MAX_EDGE,
        resizeHeight: THUMBNAIL_MAX_EDGE,
        resizeQuality: 'low',
      } as ImageBitmapOptions);
    } catch {
      // Some browsers reject resize options for some formats; a plain
      // decode + canvas downscale still bounds what we keep.
      bitmap = await createImageBitmap(blob);
    }
    try {
      const { width, height } = thumbnailSize(bitmap.width, bitmap.height);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      const out = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.72));
      return out ? URL.createObjectURL(out) : null;
    } finally {
      bitmap.close?.();
    }
  } catch {
    return null;
  }
}
