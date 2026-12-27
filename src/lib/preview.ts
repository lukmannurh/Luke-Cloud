/** Preview classification and limits (shared by Drive, Trash, Share). */
export type PreviewKind =
  | 'image' | 'video' | 'audio' | 'pdf' | 'text' | 'csv' | 'json'
  | 'markdown' | 'document' | 'archive' | 'other';

/** Blob previews (image/pdf/encrypted) are capped to protect memory.
 *  Video/audio stream with Range requests and have no size cap. */
export const BLOB_PREVIEW_MAX_BYTES = 32 * 1024 * 1024;
export const TEXT_PREVIEW_MAX_BYTES = 256 * 1024;

const IMAGE = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'avif'];
const VIDEO_STREAM = ['mp4', 'webm', 'ogg', 'm4v'];
const VIDEO_OTHER = ['mkv', 'avi', 'mov', 'wmv', 'flv', 'mpg', 'mpeg', '3gp', 'ts'];
const AUDIO = ['mp3', 'wav', 'm4a', 'ogg', 'oga', 'flac', 'aac', 'opus'];
const TEXT = ['txt', 'log', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'html', 'htm',
  'js', 'ts', 'tsx', 'jsx', 'py', 'java', 'c', 'cpp', 'h', 'css', 'sh', 'sql', 'rs', 'go', 'php', 'rb'];
const DOCUMENT = ['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'epub'];
const ARCHIVE = ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso', 'dmg', 'apk', 'deb', 'rpm', 'msi', 'exe', 'cab'];

export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

export function previewKind(name: string, mimeType?: string): PreviewKind {
  const ext = extOf(name);
  const mime = (mimeType || '').toLowerCase();
  if (IMAGE.includes(ext) || mime.startsWith('image/')) return 'image';
  if (VIDEO_STREAM.includes(ext) || VIDEO_OTHER.includes(ext) || mime.startsWith('video/')) return 'video';
  if (AUDIO.includes(ext) || mime.startsWith('audio/')) return 'audio';
  if (ext === 'pdf' || mime === 'application/pdf') return 'pdf';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'json') return 'json';
  if (ext === 'md' || ext === 'markdown') return 'markdown';
  if (TEXT.includes(ext) || mime.startsWith('text/')) return 'text';
  if (DOCUMENT.includes(ext)) return 'document';
  if (ARCHIVE.includes(ext) || /zip|rar|7z|tar|gzip|archive/.test(mime)) return 'archive';
  return 'other';
}

/** Video formats browsers can actually play inline. */
export function videoStreamable(name: string, mimeType?: string): boolean {
  const ext = extOf(name);
  if (VIDEO_OTHER.includes(ext)) return false;
  if (VIDEO_STREAM.includes(ext)) return true;
  const mime = (mimeType || '').toLowerCase();
  return mime === 'video/mp4' || mime === 'video/webm' || mime === 'video/ogg';
}

export function audioStreamable(name: string): boolean {
  return AUDIO.includes(extOf(name));
}
