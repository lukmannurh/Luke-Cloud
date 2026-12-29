/**
 * Small pure helpers that keep hostile or accidental input and bad
 * networks from breaking the app: input validation, friendly error
 * classification, and fetch/promise timeouts. Kept dependency-free
 * so they are unit-tested directly.
 */

export const USERNAME_MIN = 3;
export const USERNAME_MAX = 32;
export const DISPLAY_NAME_MAX = 60;
export const NODE_NAME_MAX = 255;
export const PASSWORD_MIN = 8;
/** bcrypt (Supabase Auth) silently truncates past 72 bytes. */
export const PASSWORD_MAX = 72;
export const INVITE_CODE_MAX = 64;

const USERNAME_RE = /^[a-z0-9_]+$/;

/** Returns an i18n key describing the problem, or null when valid. */
export function usernameProblem(raw: string): 'usernamePattern' | 'usernameTooShort' | null {
  const username = raw.trim().toLowerCase();
  if (username.length < USERNAME_MIN) return 'usernameTooShort';
  if (username.length > USERNAME_MAX || !USERNAME_RE.test(username)) return 'usernamePattern';
  return null;
}

/** Passwords of only spaces (or shorter than the minimum) are rejected. */
export function passwordProblem(
  password: string,
): 'passwordTooShort' | 'passwordSpaces' | 'passwordTooLong' | null {
  if (password.length > 0 && password.trim().length === 0) return 'passwordSpaces';
  if (password.length < PASSWORD_MIN) return 'passwordTooShort';
  if (new TextEncoder().encode(password).length > PASSWORD_MAX) return 'passwordTooLong';
  return null;
}

/** Trim, collapse whitespace, strip control chars, cap the length. */
export function cleanDisplayName(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DISPLAY_NAME_MAX)
    .trim();
}

/**
 * File/folder names: no path separators or control characters, no
 * leading/trailing dots or spaces, capped at 255 characters (the
 * usual filesystem limit). Emoji and other unicode stay allowed.
 * Returns '' when nothing usable remains.
 */
export function cleanNodeName(raw: string): string {
  const cleaned = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[/\\\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
    .trim();
  if (!cleaned || cleaned === '.' || cleaned === '..') return '';
  return cleaned.slice(0, NODE_NAME_MAX).trim();
}

export type AuthErrorKey =
  | 'inviteInvalid'
  | 'usernameTaken'
  | 'signInFailed'
  | 'networkError'
  | 'authFailed';

/**
 * Map a raw provider/DB error to a friendly message key. Raw text
 * (duplicate-key, undefined, stack fragments) must never reach the
 * user, so anything unrecognised becomes the generic failure.
 */
export function classifyAuthError(message: string): AuthErrorKey {
  const m = (message || '').toLowerCase();
  if (/invite|not registered|registered accounts|one-time/.test(m)) return 'inviteInvalid';
  if (/already registered|already exists|duplicate|unique|23505/.test(m)) return 'usernameTaken';
  if (/invalid login credentials|invalid email or password/.test(m)) return 'signInFailed';
  if (/failed to fetch|network|timeout|timed out|abort|load failed|offline/.test(m)) {
    return 'networkError';
  }
  return 'authFailed';
}

/** True for errors that look like a dropped/slow connection. */
export function isNetworkError(err: unknown): boolean {
  const m = String((err as any)?.message || err || '').toLowerCase();
  return /failed to fetch|network|timeout|timed out|abort|load failed|offline|fetch/.test(m);
}

/** fetch with a hard deadline; rejects with a timeout error. */
export async function fetchWithTimeout(
  input: RequestInfo | URL,
  init: RequestInit = {},
  timeoutMs = 30_000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (err: any) {
    if (controller.signal.aborted) throw Object.assign(new Error('timeout'), { cause: err });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/** Race a promise against a deadline (for SDK calls without signal). */
export function withTimeout<T>(promise: PromiseLike<T>, timeoutMs: number): Promise<T> {
  return Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error('timeout')), timeoutMs),
    ),
  ]);
}

/**
 * First free "name (1).ext" / "Folder (1)" among sibling names.
 * Folders keep their whole name (a dot in "Foto 2026.12" is not an
 * extension); files split at the last dot.
 */
export function uniqueCopyName(name: string, taken: Set<string>, isFolder: boolean): string {
  if (!taken.has(name)) return name;
  let base = name;
  let extension = '';
  if (!isFolder) {
    const lastDot = name.lastIndexOf('.');
    if (lastDot > 0) {
      extension = name.substring(lastDot);
      base = name.substring(0, lastDot);
    }
  }
  for (let counter = 1; ; counter++) {
    const candidate = `${base} (${counter})${extension}`;
    if (!taken.has(candidate)) return candidate;
  }
}

const TECHNICAL_ERROR_RE =
  /duplicate|violates|constraint|jwt|permission denied|row-level|rls|postgres|supabase|syntax error|typeerror|cannot read|undefined|null|stack|foreign key|not-null|invalid input|pgrst|42501|23505|failed to fetch|networkerror|http \d{3}|status code/i;

/**
 * User-facing error text: already-friendly service messages pass
 * through, raw provider/DB text becomes the caller's fallback.
 * Returns a translation KEY for network/technical errors so the
 * caller renders it in the active language.
 */
export function friendlyError(
  err: unknown, fallback: string,
): { key: 'networkError' } | { text: string } {
  if (isNetworkError(err)) return { key: 'networkError' };
  const message = String((err as any)?.message ?? (typeof err === 'string' ? err : '')).trim();
  if (!message || TECHNICAL_ERROR_RE.test(message)) return { text: fallback };
  return { text: message };
}
