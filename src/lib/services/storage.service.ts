/**
 * ═══════════════════════════════════════════════════════════════════════════
 * AetherVault — Serverless Cryptographic storage Service
 * Path: src/lib/services/storage.service.ts
 *
 * Local credential records are encrypted with a per-device key kept in
 * IndexedDB (non-extractable). No shared secret is shipped to the browser.
 * ═══════════════════════════════════════════════════════════════════════════
 */

import { EncryptedData, EncryptedCredentialRecord } from '../../types';

const DB_NAME = 'aethervault_secure_vault';
const DB_VERSION = 1;
const STORE_CREDS = 'encrypted_credentials';

let masterCryptoKey: CryptoKey | null = null;
let dbPromise: Promise<IDBDatabase> | null = null;

export function getDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_CREDS)) {
        db.createObjectStore(STORE_CREDS, { keyPath: 'credentialKey' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return dbPromise;
}

/**
 * Per-device AES-256-GCM key, generated once and kept in IndexedDB as a
 * non-extractable CryptoKey. This only protects local credential records
 * at rest on this device; it is NOT end-to-end encryption and no secret
 * is shipped in the bundle.
 */
const KEY_RECORD = '__device_key__';
async function getMasterKey(): Promise<CryptoKey> {
  if (masterCryptoKey) return masterCryptoKey;
  const db = await getDB();
  const existing = await new Promise<any>((resolve, reject) => {
    const tx = db.transaction(STORE_CREDS, 'readonly');
    const req = tx.objectStore(STORE_CREDS).get(KEY_RECORD);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  if (existing?.cryptoKey) {
    masterCryptoKey = existing.cryptoKey as CryptoKey;
    return masterCryptoKey;
  }
  masterCryptoKey = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_CREDS, 'readwrite');
    const req = tx.objectStore(STORE_CREDS).put({ credentialKey: KEY_RECORD, cryptoKey: masterCryptoKey });
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
  return masterCryptoKey;
}

// ── Deprecated local locks (Stubbed for API compatibility) ───────────────────
export async function isVaultInitialized(): Promise<boolean> { return true; }
export async function initializeVault(_password: string): Promise<void> { /* no-op */ }
export async function unlockVault(_password: string): Promise<boolean> { return true; }
export function lockVault(): void { /* no-op */ }

// ── Encryption Core ────────────────────────────────────────────────────────
export async function encryptData(plaintext: Uint8Array, keyOverride?: CryptoKey): Promise<EncryptedData> {
  const key = keyOverride || await getMasterKey();
  const iv = crypto.getRandomValues(new Uint8Array(12));
  
  const ciphertextBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    plaintext
  );

  return {
    iv,
    ciphertext: new Uint8Array(ciphertextBuffer),
  };
}

export async function decryptData(encrypted: EncryptedData, keyOverride?: CryptoKey): Promise<Uint8Array> {
  const key = keyOverride || await getMasterKey();
  const plaintextBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: encrypted.iv },
    key,
    encrypted.ciphertext
  );
  return new Uint8Array(plaintextBuffer);
}

// ── Storage API ────────────────────────────────────────────────────────────
export async function storeCredential(key: EncryptedCredentialRecord['credentialKey'], data: string): Promise<void> {
  const enc = new TextEncoder();
  const encrypted = await encryptData(enc.encode(data));

  const record: EncryptedCredentialRecord = {
    credentialKey: key,
    iv: encrypted.iv.buffer,
    ciphertext: encrypted.ciphertext.buffer,
    encryptedAt: new Date().toISOString(),
  };

  const db = await getDB();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_CREDS, 'readwrite');
    const store = tx.objectStore(STORE_CREDS);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

export async function retrieveCredential(key: EncryptedCredentialRecord['credentialKey']): Promise<string | null> {
  const db = await getDB();
  const record = await new Promise<EncryptedCredentialRecord | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_CREDS, 'readonly');
    const store = tx.objectStore(STORE_CREDS);
    const req = store.get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  if (!record) return null;

  try {
    const encrypted: EncryptedData = {
      iv: new Uint8Array(record.iv),
      ciphertext: new Uint8Array(record.ciphertext),
    };
    const decrypted = await decryptData(encrypted);
    return new TextDecoder().decode(decrypted);
  } catch (error) {
    console.warn(`[storage] Failed to decrypt credential "${key}":`, error);
    return null;
  }
}
