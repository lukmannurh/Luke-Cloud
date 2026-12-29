import { VFSNode } from '../types';

export const CATEGORIES = {
  IMAGES: 'Images',
  VIDEOS: 'Videos',
  DOCUMENTS: 'Documents',
  OTHER: 'Other'
} as const;

export type Category = typeof CATEGORIES[keyof typeof CATEGORIES];

export function getFileCategory(filename: string, mimeType?: string): Category {
  const ext = filename.split('.').pop()?.toLowerCase() || '';
  const mime = mimeType?.toLowerCase() || '';

  if (mime.startsWith('image/') || ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
    return CATEGORIES.IMAGES;
  }
  if (mime.startsWith('video/') || ['mp4', 'mkv', 'avi', 'mov', 'webm', 'ogg'].includes(ext)) {
    return CATEGORIES.VIDEOS;
  }
  if (mime === 'application/pdf' || mime === 'application/msword' || mime.includes('openxmlformats-officedocument') || mime.startsWith('text/') || ['pdf', 'docx', 'xlsx', 'pptx', 'ipynb', 'txt', 'csv'].includes(ext)) {
    return CATEGORIES.DOCUMENTS;
  }

  return CATEGORIES.OTHER;
}

export function calculateStorageBreakdown(nodes: VFSNode[]) {
  const breakdown = {
    images: 0,
    videos: 0,
    documents: 0,
    other: 0,
    total: 0
  };

  nodes.forEach(node => {
    if (node.type === 'file') {
      const size = Number(node.size) || 0;
      breakdown.total += size;
      const category = getFileCategory(node.name, node.mimeType);

      switch(category) {
        case CATEGORIES.IMAGES: breakdown.images += size; break;
        case CATEGORIES.VIDEOS: breakdown.videos += size; break;
        case CATEGORIES.DOCUMENTS: breakdown.documents += size; break;
        case CATEGORIES.OTHER: breakdown.other += size; break;
      }
    }
  });

  return breakdown;
}

export function calculateTotalStorage(nodes: VFSNode[]) {
  return calculateStorageBreakdown(nodes).total;
}

/* ------------------------------------------------------------------ */
/* Drive type filter (Semua/Gambar/Video/Audio/Dokumen/Arsip/Lainnya) */
/* ------------------------------------------------------------------ */

export type FileTypeFilter =
  | 'all' | 'image' | 'video' | 'audio' | 'document' | 'archive' | 'other';

export const FILE_TYPE_FILTERS: FileTypeFilter[] = [
  'all', 'image', 'video', 'audio', 'document', 'archive', 'other',
];

const IMAGE_EXT = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif', 'heic', 'heif', 'tif', 'tiff', 'ico'];
const VIDEO_EXT = ['mp4', 'mkv', 'webm', 'avi', 'mov', 'wmv', 'flv', 'm4v', 'mpg', 'mpeg', '3gp', 'ts', 'mts', 'vob', 'ogv'];
const AUDIO_EXT = ['mp3', 'wav', 'm4a', 'flac', 'aac', 'ogg', 'oga', 'opus', 'wma', 'aiff', 'mid', 'midi'];
const DOCUMENT_EXT = [
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp',
  'rtf', 'txt', 'md', 'csv', 'tsv', 'epub', 'mobi', 'tex', 'log', 'ipynb',
  'json', 'xml', 'html', 'htm', 'yaml', 'yml', 'toml', 'ini',
];
const ARCHIVE_EXT = [
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'lz4', 'cab',
  'iso', 'dmg', 'img', 'apk', 'deb', 'rpm', 'msi',
];

/** Extension after the last dot; '' for names like "README" or ".env". */
export function fileExtension(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/**
 * One bucket per file for the Drive filter. MIME wins over extension
 * (an .ogg can be audio or video; the stored MIME decides), except a
 * generic application/octet-stream MIME, which says nothing and falls
 * back to the extension. Note: .exe is "other", not archive — it is a
 * program, and family users look for installers under Lainnya.
 */
export function fileTypeOf(name: string, mimeType?: string): Exclude<FileTypeFilter, 'all'> {
  const ext = fileExtension(name);
  const mime = (mimeType || '').toLowerCase().split(';')[0].trim();
  if (mime && mime !== 'application/octet-stream') {
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    if (
      mime === 'application/pdf' || mime === 'application/msword' ||
      mime.includes('officedocument') || mime.includes('opendocument') ||
      mime.startsWith('text/') || mime === 'application/epub+zip' ||
      mime === 'application/rtf' || mime === 'application/json'
    ) return 'document';
    if (/zip|rar|7z|tar|gzip|bzip|xz|zstd|compressed|archive|iso9660|x-apple-diskimage/.test(mime)) {
      return 'archive';
    }
  }
  if (IMAGE_EXT.includes(ext)) return 'image';
  if (VIDEO_EXT.includes(ext)) return 'video';
  if (AUDIO_EXT.includes(ext)) return 'audio';
  if (DOCUMENT_EXT.includes(ext)) return 'document';
  if (ARCHIVE_EXT.includes(ext)) return 'archive';
  return 'other';
}

export function nodeMatchesTypeFilter(node: VFSNode, filter: FileTypeFilter): boolean {
  if (filter === 'all') return true;
  // Folders only show under "Semua": a type filter is about files, and
  // hiding folders keeps the result list honest (no empty-looking mix).
  if (node.type !== 'file') return false;
  return fileTypeOf(node.name, node.mimeType) === filter;
}

/**
 * Apply the type filter and (optionally) a name search to one folder's
 * nodes. Sorting stays with the caller, so filter + search + sort
 * compose in that order.
 */
export function filterNodes(
  nodes: VFSNode[], filter: FileTypeFilter, query = '',
): VFSNode[] {
  const q = query.trim().toLowerCase();
  return nodes.filter(
    (n) => nodeMatchesTypeFilter(n, filter) &&
      (!q || n.name.toLowerCase().includes(q)),
  );
}
