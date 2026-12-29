/**
 * Shared server-only helpers for Luke Cloud API functions.
 * Secrets are read from process.env here and never reach the browser bundle.
 */
import { createClient } from '@supabase/supabase-js';
import { createHmac, createHash, timingSafeEqual } from 'crypto';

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
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-File-Name, X-Part-Index, X-Total-Parts, X-File-Type, X-Node-Id, X-File-Size, Range');
  res.setHeader('Access-Control-Expose-Headers', 'set-auth-jwt, Content-Range, X-Total-Size, Accept-Ranges, Content-Length, Retry-After');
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
  // Vercel sets x-vercel-forwarded-for / x-real-ip at the edge; a raw
  // client-supplied x-forwarded-for is only a last resort.
  const vercel = (req.headers?.['x-vercel-forwarded-for'] as string) || '';
  const real = (req.headers?.['x-real-ip'] as string) || '';
  const fwd = (req.headers?.['x-forwarded-for'] as string) || '';
  return (vercel || real || fwd).split(',')[0].trim() || 'unknown';
}

/** Seconds until the rate-limit window for key resets (0 = not limited). */
export function rateLimitRetryAfter(key: string): number {
  const entry = hits.get(key);
  if (!entry) return 0;
  return Math.max(0, Math.ceil((entry.resetAt - Date.now()) / 1000));
}

export function tooMany(res: any, key: string, message = 'Too many requests, try again later') {
  res.setHeader('Retry-After', String(Math.max(1, rateLimitRetryAfter(key))));
  return json(res, 429, { error: message });
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** Proof for server-only RPCs: sha256 of the hook secret. The database
 *  stores only sha256 of this value, so neither leaks the secret. */
export function hookProof(): string {
  const secret = process.env.SUPABASE_HOOK_SECRET || '';
  return secret ? sha256Hex(secret) : '';
}

/**
 * Authenticated AND activated user. Pending Google accounts (no invite
 * yet) are rejected here and by RLS; they can only call activation.
 */
export async function requireActiveUser(
  req: any,
): Promise<{ id: string; email?: string } | { pending: true; id: string } | null> {
  const user = await requireUser(req);
  if (!user) return null;
  const { data, error } = await supabaseAsCaller(req).rpc('is_active_user', { p_uid: user.id });
  if (error || data !== true) return { pending: true, id: user.id };
  return user;
}

export function isPending(u: any): boolean {
  return !!u && u.pending === true;
}

/** Short-lived HMAC preview token bound to one node (+ owner or share). */
export interface PreviewTokenPayload {
  n: string; // node id
  u?: string; // owner user id (owner scope)
  sh?: string; // share token hash (share scope)
  exp: number;
}

function previewKey(): Buffer | null {
  const secret =
    process.env.CHUNK_SIGNING_SECRET?.trim() ||
    process.env.SUPABASE_HOOK_SECRET?.trim() ||
    process.env.TELEGRAM_BOT_TOKEN_P?.trim() ||
    botTokens()[0] || '';
  if (!secret) return null;
  return createHash('sha256').update(`luke-cloud-preview-v1:${secret}`).digest();
}

export function signPreviewToken(payload: PreviewTokenPayload): string {
  const key = previewKey();
  if (!key) return '';
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', key).update(body).digest('base64url');
  return `${body}.${sig}`;
}

export function verifyPreviewToken(token: string): PreviewTokenPayload | null {
  const key = previewKey();
  if (!key || !token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expected = createHmac('sha256', key).update(body).digest('base64url');
  const a = Buffer.from(sig); const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.n || !payload.exp || payload.exp * 1000 < Date.now()) return null;
    return payload;
  } catch { return null; }
}

/** Parse an HTTP Range header against a total size. Null = invalid. */
export function parseRange(
  header: string | undefined, total: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'unsatisfiable';
  if (total <= 0) return 'unsatisfiable';
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (!suffix) return 'unsatisfiable';
    return { start: Math.max(0, total - suffix), end: total - 1 };
  }
  const start = Number(m[1]);
  if (start >= total) return 'unsatisfiable';
  const end = m[2] === '' ? total - 1 : Math.min(Number(m[2]), total - 1);
  if (end < start) return 'unsatisfiable';
  return { start, end };
}

/** Bot tokens, server-side only (TELEGRAM_BOT_TOKEN_* env, no VITE_
 *  prefix: a VITE_ variable would be embedded in the browser bundle). */
export function botTokens(): string[] {
  const names = [
    'TELEGRAM_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN_P',
    'TELEGRAM_BOT_TOKEN_W1', 'TELEGRAM_BOT_TOKEN_W2', 'TELEGRAM_BOT_TOKEN_W3',
    'TELEGRAM_BOT_TOKEN_W4', 'TELEGRAM_BOT_TOKEN_W5',
    'VERCEL_TELEGRAM_BOT_TOKEN',
  ];
  return [...new Set(names.map((n) => process.env[n]?.trim()).filter(Boolean) as string[])];
}

/**
 * Bot rotation: start at a seed-derived offset so consecutive chunks
 * (seed = partIndex) spread across all bots instead of hammering the
 * first one. Remaining bots follow in order as fallbacks.
 * Returns [token, botIndex] pairs; botIndex is safe to log/return.
 */
export function rotatedBots(seed: number): Array<{ token: string; index: number }> {
  const tokens = botTokens();
  if (!tokens.length) return [];
  const start = ((Math.trunc(seed) % tokens.length) + tokens.length) % tokens.length;
  return tokens.map((_, i) => {
    const index = (start + i) % tokens.length;
    return { token: tokens[index], index };
  });
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Max total file size accepted by the app: 1.8 GiB plaintext,
 *  chunked at 3.5 MB (527 chunks). The server cap adds the AES-GCM
 *  tag overhead (600 chunks x 16 B) so an encrypted max-size file
 *  is not rejected for its tags. */
export const MAX_FILE_BYTES = Math.floor(1.8 * 1024 * 1024 * 1024) + 9600;

export function telegramApiCreds(): { apiId: number; apiHash: string } {
  return {
    apiId: Number(env('TELEGRAM_API_ID')) || 0,
    apiHash: env('TELEGRAM_API_HASH'),
  };
}

/**
 * Five Telegram storage groups (bots are admins in all of them):
 * Cloud Docs, Cloud Images, Cloud Videos, Cloud Compressed File,
 * Cloud Storage 101 (everything else). Channel IDs come from server env
 * when set, else the known group IDs. Never exposed to the browser.
 */
function channelEnv(name: string, fallback: string): string {
  return process.env[name] || fallback;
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
/** The five storage channels; chunk download/delete never leave these. */
export const STORAGE_CHANNELS = new Set(Object.values(CHANNELS));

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

/**
 * Chunk reference signing (2026-12-27 audit fix).
 * raw_ref is client-writable, so a chunk reference alone proves nothing.
 * At upload the server HMAC-signs (userId, channelId, messageId, fileId,
 * partIndex); download/delete only serve a chunk whose signature verifies
 * for the node owner, or that is in the storage_chunks registry for that
 * node (legacy backfill, or an upload row carrying a valid signature).
 * The signing key derives from a server-only secret: CHUNK_SIGNING_SECRET
 * when set, else the primary bot token. Rotating that token invalidates
 * signatures, but registry rows remain and can be re-trusted by marking
 * them source='backfill' after checking node ownership in SQL.
 */
function chunkSigningKey(): Buffer | null {
  const secret =
    process.env.CHUNK_SIGNING_SECRET?.trim() ||
    process.env.TELEGRAM_BOT_TOKEN_P?.trim() ||
    process.env.TELEGRAM_BOT_TOKEN?.trim() ||
    botTokens()[0] ||
    '';
  if (!secret) return null;
  return createHash('sha256').update(`luke-cloud-chunk-signing-v1:${secret}`).digest();
}

export interface ChunkIdentity {
  channelId: string;
  messageId?: number | null;
  fileId?: string | null;
  partIndex: number;
}

function chunkPayload(userId: string, chunk: ChunkIdentity): string {
  return [
    'v1',
    userId,
    formatBotChatId(String(chunk.channelId || '')),
    chunk.messageId ? String(Math.trunc(Number(chunk.messageId))) : '',
    chunk.fileId || '',
    String(Math.trunc(Number(chunk.partIndex))),
  ].join('|');
}

export function signChunk(userId: string, chunk: ChunkIdentity): string {
  const key = chunkSigningKey();
  if (!key) return '';
  return createHmac('sha256', key).update(chunkPayload(userId, chunk)).digest('base64url');
}

export function verifyChunkSignature(
  userId: string,
  chunk: ChunkIdentity,
  signature: string | null | undefined,
): boolean {
  if (!signature || !userId) return false;
  const expected = signChunk(userId, chunk);
  if (!expected) return false;
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isStorageChannel(channelId: string | null | undefined): boolean {
  return !!channelId && STORAGE_CHANNELS.has(formatBotChatId(String(channelId)));
}

export interface RegistryChunk {
  part_index: number;
  channel_id: string;
  message_id: number | null;
  file_id: string | null;
  chunk_size: number | null;
  signature: string | null;
  source: string;
  user_id: string;
}

/**
 * Decide whether one raw_ref chunk may be served for a node owned by
 * ownerId. True only when the channel is a storage channel AND either
 * the chunk carries a valid server signature for the owner, or the
 * registry holds this exact chunk for this node (backfill row, or an
 * upload row whose stored signature verifies for the owner).
 */
export function chunkAuthorized(
  ownerId: string,
  chunk: ChunkIdentity & { signature?: string | null },
  registry: RegistryChunk[],
): boolean {
  if (!isStorageChannel(chunk.channelId)) return false;
  if (verifyChunkSignature(ownerId, chunk, chunk.signature)) return true;
  const channelId = formatBotChatId(String(chunk.channelId));
  const row = registry.find(
    (r) =>
      Number(r.part_index) === Number(chunk.partIndex) &&
      r.user_id === ownerId &&
      formatBotChatId(String(r.channel_id)) === channelId &&
      (r.message_id == null || Number(r.message_id) === Number(chunk.messageId || 0)) &&
      (!r.file_id || !chunk.fileId || r.file_id === chunk.fileId) &&
      // A row an attacker registered directly (no server signature) is
      // worthless; backfill rows predate signing and are the trusted
      // snapshot. Upload rows must carry a signature that verifies.
      (r.source === 'backfill' ||
        verifyChunkSignature(ownerId, chunk, r.signature)),
  );
  return !!row;
}


/**
 * Bot pool load balancer (per serverless instance; state resets on cold
 * start, which is fine: rotation seed still spreads chunks across bots).
 * Picks least-loaded healthy bot first, round-robin seed as tiebreak,
 * circuit-breaks a bot after repeated errors / 429 with cooldown.
 */
interface BotHealth {
  inFlight: number;
  success: number;
  failure: number;
  consecutiveFailures: number;
  cooldownUntil: number;
}
const botHealth = new Map<number, BotHealth>();
const BOT_MAX_INFLIGHT = 4;

function healthOf(index: number): BotHealth {
  let h = botHealth.get(index);
  if (!h) {
    h = { inFlight: 0, success: 0, failure: 0, consecutiveFailures: 0, cooldownUntil: 0 };
    botHealth.set(index, h);
  }
  return h;
}

/** Bots ordered best-first for this chunk: healthy + least loaded. */
export function poolOrder(seed: number): Array<{ token: string; index: number }> {
  const now = Date.now();
  return rotatedBots(seed)
    .map((b, order) => ({ ...b, order, h: healthOf(b.index) }))
    .sort((a, b) => {
      const aCool = a.h.cooldownUntil > now ? 1 : 0;
      const bCool = b.h.cooldownUntil > now ? 1 : 0;
      if (aCool !== bCool) return aCool - bCool;
      const aFull = a.h.inFlight >= BOT_MAX_INFLIGHT ? 1 : 0;
      const bFull = b.h.inFlight >= BOT_MAX_INFLIGHT ? 1 : 0;
      if (aFull !== bFull) return aFull - bFull;
      if (a.h.inFlight !== b.h.inFlight) return a.h.inFlight - b.h.inFlight;
      return a.order - b.order;
    })
    .map(({ token, index }) => ({ token, index }));
}

export function botAcquire(index: number) { healthOf(index).inFlight += 1; }
export function botRelease(index: number) {
  const h = healthOf(index);
  h.inFlight = Math.max(0, h.inFlight - 1);
}
export function botSuccess(index: number) {
  const h = healthOf(index);
  h.success += 1;
  h.consecutiveFailures = 0;
}
export function botFailure(index: number, status?: number, retryAfterSec?: number) {
  const h = healthOf(index);
  h.failure += 1;
  h.consecutiveFailures += 1;
  if (status === 429) {
    h.cooldownUntil = Date.now() + Math.min(Math.max(retryAfterSec || 5, 1), 60) * 1000;
  } else if (status === 401 || status === 403 || h.consecutiveFailures >= 3) {
    h.cooldownUntil = Date.now() + 60 * 1000;
  }
}
export function botPoolMetrics() {
  return [...botHealth.entries()].map(([index, h]) => ({
    index, success: h.success, failure: h.failure, inFlight: h.inFlight,
    coolingDown: h.cooldownUntil > Date.now(),
  }));
}
