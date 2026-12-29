/**
 * Pure helpers for self-service account deletion (api/auth/
 * delete-account.ts), split out so they are unit-testable without a
 * database or Telegram.
 */
import { formatBotChatId } from './_lib.js';
import type { Chunk } from './_storage.js';

/**
 * Typed-username confirmation. Case-insensitive, surrounding space
 * ignored. The email prefix is also accepted: some accounts show it
 * as the username in the UI while the profile row holds another
 * spelling, and this confirmation guards against accidents — the
 * password re-entry (when the account has one) is the real check.
 */
export function usernameConfirmed(
  typed: unknown, username: string | null | undefined, email: string | null | undefined,
): boolean {
  const t = String(typed || '').trim().toLowerCase();
  if (!t) return false;
  const candidates = [
    String(username || '').trim().toLowerCase(),
    String(email || '').split('@')[0].trim().toLowerCase(),
  ].filter(Boolean);
  return candidates.includes(t);
}

/**
 * Copies of a file share Telegram chunk messages. When the whole
 * account goes, each message must be deleted once, not once per
 * copy (a second delete would report "not found" and look like a
 * partial failure).
 */
export function dedupeChunks(chunks: Chunk[]): Chunk[] {
  const seen = new Set<string>();
  const out: Chunk[] = [];
  for (const chunk of chunks) {
    if (!chunk.messageId) continue;
    const key = `${formatBotChatId(String(chunk.channelId || ''))}:${chunk.messageId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(chunk);
  }
  return out;
}
