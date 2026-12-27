/**
 * Client-side end-to-end encryption (opt-in per file).
 *  - Random AES-GCM-256 file key, wrapped by a key derived from the
 *    user's passphrase with PBKDF2-SHA256 (600k iterations, 16-byte
 *    salt). The passphrase never leaves the browser.
 *  - Each 3.5 MB plaintext chunk is encrypted separately (AES-GCM,
 *    IV = 8-byte random prefix + 32-bit chunk counter), so download
 *    and preview decrypt chunk by chunk and a wrong passphrase is
 *    rejected by key unwrapping before any byte is served.
 *  - Server and Telegram only ever see ciphertext. File name, size
 *    (approximate) and the wrapped key metadata stay visible; that
 *    limit is stated in the UI.
 */
export interface EncryptionMeta {
  v: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string; // base64
  wrappedKey: string; // base64 (AES-GCM wrap)
  wrapIv: string; // base64
  ivPrefix: string; // base64, 8 bytes
  chunkPlain: number;
  originalSize: number;
  cipherSize: number;
  originalMime: string;
}

export const ENC_CHUNK_PLAIN = Math.floor(3.5 * 1024 * 1024);
const TAG_BYTES = 16;
export const ITERATIONS = 600_000;

function b64(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function cipherSizeFor(originalSize: number): number {
  if (originalSize === 0) return 0;
  const chunks = Math.ceil(originalSize / ENC_CHUNK_PLAIN);
  return originalSize + chunks * TAG_BYTES;
}

async function deriveKek(passphrase: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['wrapKey', 'unwrapKey'],
  );
}

export interface EncryptionSession {
  meta: EncryptionMeta;
  encryptChunk(index: number, plain: ArrayBuffer): Promise<ArrayBuffer>;
}

export async function createEncryption(
  passphrase: string, originalSize: number, originalMime: string,
): Promise<EncryptionSession> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const wrapIv = crypto.getRandomValues(new Uint8Array(12));
  const ivPrefix = crypto.getRandomValues(new Uint8Array(8));
  const fileKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'],
  );
  const kek = await deriveKek(passphrase, salt, ITERATIONS);
  const wrapped = await crypto.subtle.wrapKey('raw', fileKey, kek, {
    name: 'AES-GCM', iv: wrapIv as BufferSource,
  });
  const meta: EncryptionMeta = {
    v: 1, kdf: 'PBKDF2-SHA256', iterations: ITERATIONS,
    salt: b64(salt), wrappedKey: b64(new Uint8Array(wrapped)),
    wrapIv: b64(wrapIv), ivPrefix: b64(ivPrefix),
    chunkPlain: ENC_CHUNK_PLAIN, originalSize,
    cipherSize: cipherSizeFor(originalSize), originalMime,
  };
  return {
    meta,
    encryptChunk: (index, plain) => crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: chunkIv(ivPrefix, index) as BufferSource }, fileKey, plain,
    ),
  };
}

function chunkIv(ivPrefix: Uint8Array, index: number): Uint8Array {
  const iv = new Uint8Array(12);
  iv.set(ivPrefix.subarray(0, 8), 0);
  new DataView(iv.buffer).setUint32(8, index, false);
  return iv;
}

export interface DecryptionSession {
  meta: EncryptionMeta;
  decryptChunk(index: number, cipher: ArrayBuffer): Promise<ArrayBuffer>;
  /** Ciphertext byte range [offset, length) for plaintext chunk i. */
  cipherRange(index: number): { offset: number; length: number };
  chunkCount: number;
}

/** Throws when the passphrase is wrong (key unwrap fails). */
export async function openDecryption(
  passphrase: string, meta: EncryptionMeta,
): Promise<DecryptionSession> {
  const kek = await deriveKek(passphrase, unb64(meta.salt), meta.iterations);
  let fileKey: CryptoKey;
  try {
    fileKey = await crypto.subtle.unwrapKey(
      'raw', unb64(meta.wrappedKey) as BufferSource, kek,
      { name: 'AES-GCM', iv: unb64(meta.wrapIv) as BufferSource },
      { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
    );
  } catch {
    throw new Error('WRONG_PASSPHRASE');
  }
  const ivPrefix = unb64(meta.ivPrefix);
  const chunkCount = meta.originalSize === 0
    ? 0 : Math.ceil(meta.originalSize / meta.chunkPlain);
  return {
    meta,
    chunkCount,
    cipherRange(index: number) {
      const plainLen = Math.min(meta.chunkPlain, meta.originalSize - index * meta.chunkPlain);
      return {
        offset: index * (meta.chunkPlain + TAG_BYTES),
        length: plainLen + TAG_BYTES,
      };
    },
    decryptChunk: async (index, cipher) => {
      try {
        return await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: chunkIv(ivPrefix, index) as BufferSource }, fileKey, cipher,
        );
      } catch {
        throw new Error('DECRYPT_FAILED');
      }
    },
  };
}

export function isEncryptedNode(node: any): boolean {
  return !!node?.rawRef?.encryption || !!node?.encryption;
}

export function encryptionOf(node: any): EncryptionMeta | null {
  return node?.rawRef?.encryption || node?.encryption || null;
}

/** Display size: original size for encrypted files. */
export function effectiveSize(node: any): number {
  const enc = encryptionOf(node);
  return enc ? enc.originalSize : Number(node?.size || 0);
}

/** Re-open an encryption session from stored metadata (upload resume):
 *  unwraps the same file key with the passphrase, so remaining chunks
 *  encrypt identically to the original session. Throws
 *  WRONG_PASSPHRASE when the passphrase does not match. */
export async function resumeEncryption(
  passphrase: string, meta: EncryptionMeta,
): Promise<EncryptionSession> {
  const kek = await deriveKek(passphrase, unb64(meta.salt), meta.iterations);
  let fileKey: CryptoKey;
  try {
    fileKey = await crypto.subtle.unwrapKey(
      'raw', unb64(meta.wrappedKey) as BufferSource, kek,
      { name: 'AES-GCM', iv: unb64(meta.wrapIv) as BufferSource },
      { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
    );
  } catch {
    throw new Error('WRONG_PASSPHRASE');
  }
  const ivPrefix = unb64(meta.ivPrefix);
  return {
    meta,
    encryptChunk: (index, plain) => crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: chunkIv(ivPrefix, index) as BufferSource }, fileKey, plain,
    ),
  };
}
