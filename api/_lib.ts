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
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-File-Name, X-Part-Index');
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
  return [...new Set(names.map((n) => process.env[n]).filter(Boolean) as string[])];
}

export function telegramApiCreds(): { apiId: number; apiHash: string } {
  return {
    apiId: Number(env('TELEGRAM_API_ID', 'VITE_TELEGRAM_API_ID')) || 0,
    apiHash: env('TELEGRAM_API_HASH', 'VITE_TELEGRAM_API_HASH'),
  };
}

const CHANNEL_MAP: Record<string, string> = {
  jpg: '-1004359856680', jpeg: '-1004359856680', png: '-1004359856680',
  gif: '-1004359856680', webp: '-1004359856680',
  mp4: '-1004381141913', mkv: '-1004381141913', webm: '-1004381141913', avi: '-1004381141913',
  pdf: '-1004398954359', docx: '-1004398954359', txt: '-1004398954359', xlsx: '-1004398954359',
  zip: '-1004477097252', rar: '-1004477097252', '7z': '-1004477097252',
};
export const FALLBACK_CHANNEL = '-1004294207603';
export const ADMIN_CHANNEL = '-1004405764561';
export const KNOWN_CHANNELS = new Set([...Object.values(CHANNEL_MAP), FALLBACK_CHANNEL, ADMIN_CHANNEL]);

export function channelForFile(filename: string): string {
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  return CHANNEL_MAP[ext] ?? FALLBACK_CHANNEL;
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
