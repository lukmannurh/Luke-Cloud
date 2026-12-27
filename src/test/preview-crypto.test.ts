import { describe, it, expect } from 'vitest';
import { createEncryption, openDecryption, cipherSizeFor, ENC_CHUNK_PLAIN } from '../lib/crypto';
import { previewKind, videoStreamable } from '../lib/preview';
import { parseRange, signPreviewToken, verifyPreviewToken } from '../../api/_lib';

describe('preview classification', () => {
  it('classifies formats', () => {
    expect(previewKind('a.JPG')).toBe('image');
    expect(previewKind('a.mp4')).toBe('video');
    expect(previewKind('a.mp3')).toBe('audio');
    expect(previewKind('a.pdf')).toBe('pdf');
    expect(previewKind('a.csv')).toBe('csv');
    expect(previewKind('a.json')).toBe('json');
    expect(previewKind('a.md')).toBe('markdown');
    expect(previewKind('a.py')).toBe('text');
    expect(previewKind('a.docx')).toBe('document');
    expect(previewKind('a.zip')).toBe('archive');
    expect(previewKind('noext')).toBe('other');
  });
  it('only streamable video plays inline', () => {
    expect(videoStreamable('a.mp4')).toBe(true);
    expect(videoStreamable('a.webm')).toBe(true);
    expect(videoStreamable('a.mkv')).toBe(false);
    expect(videoStreamable('a.avi')).toBe(false);
  });
});

describe('range parsing', () => {
  it('parses open, closed and suffix ranges', () => {
    expect(parseRange('bytes=0-99', 1000)).toEqual({ start: 0, end: 99 });
    expect(parseRange('bytes=500-', 1000)).toEqual({ start: 500, end: 999 });
    expect(parseRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=900-2000', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseRange('bytes=1000-', 1000)).toBe('unsatisfiable');
    expect(parseRange('bytes=abc', 1000)).toBe('unsatisfiable');
    expect(parseRange(undefined, 1000)).toBeNull();
  });
});

describe('preview tokens', () => {
  it('signs, verifies, rejects tamper and expiry', () => {
    process.env.CHUNK_SIGNING_SECRET = 'test-secret-for-unit-tests';
    const token = signPreviewToken({ n: 'node-1', u: 'user-1', exp: Math.floor(Date.now() / 1000) + 60 });
    expect(verifyPreviewToken(token)?.n).toBe('node-1');
    expect(verifyPreviewToken(token + 'x')).toBeNull();
    const expired = signPreviewToken({ n: 'node-1', exp: Math.floor(Date.now() / 1000) - 10 });
    expect(verifyPreviewToken(expired)).toBeNull();
  });
});

describe('client-side encryption', () => {
  it('round-trips chunks and rejects a wrong passphrase', async () => {
    const plain = new TextEncoder().encode('hello luke cloud '.repeat(100));
    const session = await createEncryption('correct horse battery', plain.length, 'text/plain');
    expect(session.meta.cipherSize).toBe(cipherSizeFor(plain.length));
    const cipher = await session.encryptChunk(0, plain.buffer as ArrayBuffer);
    expect(new Uint8Array(cipher)).not.toEqual(plain);
    const opened = await openDecryption('correct horse battery', session.meta);
    const back = new Uint8Array(await opened.decryptChunk(0, cipher));
    expect(Array.from(back)).toEqual(Array.from(plain));
    await expect(openDecryption('wrong passphrase', session.meta))
      .rejects.toThrow('WRONG_PASSPHRASE');
  });
  it('cipher size accounts for per-chunk tags', () => {
    expect(cipherSizeFor(0)).toBe(0);
    expect(cipherSizeFor(100)).toBe(116);
    expect(cipherSizeFor(ENC_CHUNK_PLAIN + 1)).toBe(ENC_CHUNK_PLAIN + 1 + 32);
  });
});
