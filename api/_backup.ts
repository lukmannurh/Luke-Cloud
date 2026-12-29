/**
 * Daily metadata backup payload helpers (used by api/cron/keepalive.ts).
 * The metadata_backup RPC already excludes secrets; stripSecrets is a
 * second, independent pass so a future RPC change cannot quietly put
 * a signature/token/hash into the Telegram admin channel.
 */
import { gzipSync } from 'zlib';

const SECRET_KEYS = new Set([
  'signature', 'token', 'token_hash', 'code_hash', 'password',
  'encrypted_password', 'proof', 'proof_hash', 'bot_token',
  'access_token', 'refresh_token', 'secret',
]);

export function stripSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripSecrets);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (SECRET_KEYS.has(key.toLowerCase())) continue;
      out[key] = stripSecrets(v);
    }
    return out;
  }
  return value;
}

/** Telegram Bot API sendDocument cap is 50 MB; stay well under it. */
export const BACKUP_PLAIN_MAX_BYTES = 20 * 1024 * 1024;

export function backupFilename(date: Date, gzipped: boolean): string {
  const day = date.toISOString().slice(0, 10);
  return `luke-cloud-metadata-${day}.json${gzipped ? '.gz' : ''}`;
}

export function chooseBackupPayload(
  metadata: unknown, date = new Date(),
): { body: Buffer; filename: string; gzipped: boolean; jsonBytes: number } {
  const json = JSON.stringify(stripSecrets(metadata));
  const jsonBytes = Buffer.byteLength(json, 'utf8');
  if (jsonBytes <= BACKUP_PLAIN_MAX_BYTES) {
    return { body: Buffer.from(json, 'utf8'), filename: backupFilename(date, false), gzipped: false, jsonBytes };
  }
  return {
    body: gzipSync(Buffer.from(json, 'utf8')),
    filename: backupFilename(date, true),
    gzipped: true,
    jsonBytes,
  };
}
