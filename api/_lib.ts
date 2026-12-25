/**
 * Shared server-only helpers for Luke Cloud API functions.
 * Secrets are read from process.env here and never reach the browser bundle.
 */
import { createClient } from '@supabase/supabase-js';

export const ALLOWED_ORIGINS = [
  'https://lukman-cloud.vercel.app',
  'https://luke-cloud.vercel.app',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export function applyCors(req: any, res: any): boolean {
  const origin = req.headers?.origin as string | undefined;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-File-Name, X-Part-Index, X-File-Type');
  res.setHeader('Access-Control-Expose-Headers', 'set-auth-jwt, Content-Range, X-Total-Size');
  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return true;
  }
  return false;
}

export function json(res: any, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(body));
}

function env(...names: string[]): string {
  for (const n of names) {
    const v = process.env[n];
    if (v) return v;
  }
  return '';
}

export function supabaseAnon() {
  return createClient(
    env('SUPABASE_URL', 'VITE_SUPABASE_URL'),
    env('SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY'),
    { auth: { persistSession: false } },
  );
}

/** Supabase client acting as the caller (RLS applies) or anon when no JWT. */
export function supabaseAsCaller(req: any) {
  const auth = (req.headers?.authorization as string) || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  return createClient(
    env('SUPABASE_URL', 'VITE_SUPABASE_URL'),
    env('SUPABASE_ANON_KEY', 'VITE_SUPABASE_ANON_KEY'),
    {
      auth: { persistSession: false },
      global: token ? { headers: { Authorization: `Bearer ${token}` } } : undefined,
    },
  );
}

export async function requireUser(req: any): Promise<{ id: string; email?: string } | null> {
  const auth = (req.headers?.authorization as string) || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
  if (!token) return null;
  const { data, error } = await supabaseAnon().auth.getUser(token);
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email };
}

// Simple per-instance rate limit (best effort; resets on cold start).
const hits = new Map<string, { count: number; resetAt: number }>();
export function rateLimited(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  const entry = hits.get(key);
  if (!entry || entry.resetAt <= now) {
    hits.set(key, { count: 1, resetAt: now + windowMs });
    return false;
  }
  entry.count += 1;
  return entry.count > limit;
}

export function clientIp(req: any): string {
  const fwd = (req.headers?.['x-forwarded-for'] as string) || '';
  return fwd.split(',')[0].trim() || 'unknown';
}

/** Bot tokens, server-side only. Legacy VITE_-prefixed names are read here
 *  (in api/) so existing Vercel env keeps working; they must be rotated and
 *  renamed to TELEGRAM_BOT_TOKEN_* without the VITE_ prefix. */
export function botTokens(): string[] {
  const names = [
    'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN_P',
    'TELEGRAM_BOT_TOKEN_W1', 'TELEGRAM_BOT_TOKEN_W2', 'TELEGRAM_BOT_TOKEN_W3',
    'TELEGRAM_BOT_TOKEN_W4', 'TELEGRAM_BOT_TOKEN_W5',
    'VERCEL_TELEGRAM_BOT_TOKEN',
    'VITE_TELEGRAM_BOT_TOKEN', 'VITE_TELEGRAM_BOT_TOKEN_P',
    'VITE_TELEGRAM_BOT_TOKEN_W1', 'VITE_TELEGRAM_BOT_TOKEN_W2',
    'VITE_TELEGRAM_BOT_TOKEN_W3', 'VITE_TELEGRAM_BOT_TOKEN_W4',
    'VITE_TELEGRAM_BOT_TOKEN_W5',
  ];
  return [...new Set(names.map((n) => process.env[n]?.trim()).filter(Boolean) as string[])];
}

export function telegramApiCreds(): { apiId: number; apiHash: string } {
  return {
    apiId: Number(env('TELEGRAM_API_ID', 'VITE_TELEGRAM_API_ID')) || 0,
    apiHash: env('TELEGRAM_API_HASH', 'VITE_TELEGRAM_API_HASH'),
  };
}

/**
 * Five Telegram storage groups (bots are admins in all of them):
 * Cloud Docs, Cloud Images, Cloud Videos, Cloud Compressed File,
 * Cloud Storage 101 (everything else). Channel IDs come from server env
 * when set, else the known group IDs. Never exposed to the browser.
 */
function channelEnv(name: string, fallback: string): string {
  return process.env[name] || process.env[`VITE_${name}`] || fallback;
}
export const CHANNELS = {
  docs: channelEnv('TG_CHANNEL_DOC', '-1004398954359'),
  images: channelEnv('TG_CHANNEL_IMAGE', '-1004359856680'),
  videos: channelEnv('TG_CHANNEL_VIDEO', '-1004381141913'),
  compressed: channelEnv('TG_CHANNEL_ARCHIVE', '-1004477097252'),
  fallback: channelEnv('TG_CHANNEL_FALLBACK', '-1004294207603'),
};
export const FALLBACK_CHANNEL = CHANNELS.fallback;
export const ADMIN_CHANNEL = '-1004405764561';
export const KNOWN_CHANNELS = new Set([...Object.values(CHANNELS), ADMIN_CHANNEL]);

const EXT_CATEGORY: Record<string, keyof typeof CHANNELS> = {};
for (const e of ['pdf','doc','docx','txt','md','rtf','odt','xls','xlsx','csv','ppt','pptx','odp','ods','epub','mobi','tex','log','json','xml','html','htm','yaml','yml','toml','ini','cfg']) EXT_CATEGORY[e] = 'docs';
for (const e of ['jpg','jpeg','png','gif','webp','bmp','svg','ico','tiff','tif','heic','heif','avif','raw','cr2','nef','psd','ai']) EXT_CATEGORY[e] = 'images';
for (const e of ['mp4','mkv','webm','avi','mov','wmv','flv','m4v','mpg','mpeg','3gp','ts','mts','vob']) EXT_CATEGORY[e] = 'videos';
for (const e of ['zip','rar','7z','tar','gz','bz2','xz','zst','lz4','cab','iso','dmg','img','apk','deb','rpm','msi','exe']) EXT_CATEGORY[e] = 'compressed';

export function channelForFile(filename: string, mimeType?: string): string {
  const mime = (mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) return CHANNELS.images;
  if (mime.startsWith('video/')) return CHANNELS.videos;
  if (/zip|rar|7z|tar|gzip|compressed|archive|iso9660/.test(mime)) return CHANNELS.compressed;
  if (/pdf|msword|officedocument|text\/|epub|rtf|spreadsheet|presentation/.test(mime)) return CHANNELS.docs;
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return CHANNELS[EXT_CATEGORY[ext] ?? 'fallback'];
}

export function formatBotChatId(id: string): string {
  if (id.startsWith('-') && !id.startsWith('-100')) return `-100${id.slice(1)}`;
  return id;
}

export async function readBody(req: any, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) throw new Error('PAYLOAD_TOO_LARGE');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

export async function readJson(req: any): Promise<any> {
  const buf = await readBody(req, 64 * 1024);
  if (!buf.length) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { return {}; }
}
