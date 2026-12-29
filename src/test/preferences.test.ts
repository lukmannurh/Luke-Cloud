import { describe, it, expect } from 'vitest';
import { translations, translate, formatSize } from '../lib/preferences';
import { normalizeRecoveryCode } from '../../api/auth/recovery';
import { PREVIEW_MAX_BYTES, SEGMENT_BYTES, parseParts } from '../lib/services/download.service';
import { MAX_FILE_BYTES, CHUNK_BYTES, uploadService } from '../lib/services/upload.service';

describe('translations', () => {
  it('has the same keys in English and Indonesian', () => {
    expect(Object.keys(translations.id).sort()).toEqual(Object.keys(translations.en).sort());
  });
  it('interpolates variables in both languages', () => {
    expect(translate('en', 'movedToTrash', { name: 'a.txt' })).toContain('a.txt');
    expect(translate('id', 'movedToTrash', { name: 'a.txt' })).toContain('a.txt');
    expect(translate('id', 'trash')).toBe('Sampah');
  });
  it('formats sizes per language', () => {
    expect(formatSize(1536, 'en')).toBe('1.5 KB');
    expect(formatSize(1536, 'id')).toBe('1,5 KB');
    expect(formatSize(0, 'en')).toBe('0 B');
  });
});

describe('recovery codes', () => {
  it('normalizes case, spaces, and dashes', () => {
    expect(normalizeRecoveryCode(' luke-abcde fghij ')).toBe('LUKEABCDEFGHIJ');
  });
});

describe('file limits', () => {
  it('keeps documented limits', () => {
    expect(MAX_FILE_BYTES).toBe(Math.floor(1.8 * 1024 * 1024 * 1024));
    expect(CHUNK_BYTES).toBeLessThan(4 * 1024 * 1024);
    expect(SEGMENT_BYTES).toBe(4 * 1024 * 1024);
    expect(PREVIEW_MAX_BYTES).toBe(32 * 1024 * 1024);
  });
  it('parses chunk lists and empty refs', () => {
    expect(parseParts(null)).toEqual([]);
    expect(parseParts({ chunks: [] })).toEqual([]);
    expect(parseParts({ chunks: [{ messageId: 1, partIndex: 0 }] })).toHaveLength(1);
  });
  it('uploads a 0-byte file as an empty reference without chunks', async () => {
    const ref: any = await uploadService.uploadToTelegram(
      new File([], 'empty.txt'), undefined, 'node-1');
    expect(ref.empty).toBe(true);
    expect(ref.chunks).toEqual([]);
    expect(ref.totalParts).toBe(0);
  });
});

describe('upload response handling', () => {
  it('retries a null storage response and reports live progress', async () => {
    const { supabase } = await import('../lib/services/supabaseClient');
    const originalGetSession = supabase.auth.getSession.bind(supabase.auth);
    (supabase.auth as any).getSession = async () => ({
      data: { session: { access_token: 'test-token' } },
    });
    let calls = 0;
    class FakeXHR {
      status = 0; responseText = ''; timeout = 0;
      upload: any = {};
      onload: any = null; onerror: any = null; ontimeout: any = null; onabort: any = null;
      open() {}
      setRequestHeader() {}
      getResponseHeader() { return null; }
      send(body: Blob) {
        calls += 1;
        const total = body.size;
        // Byte-level progress like a real slow connection.
        this.upload.onprogress?.({ lengthComputable: true, loaded: Math.floor(total / 2), total });
        this.upload.onprogress?.({ lengthComputable: true, loaded: total, total });
        this.status = 200;
        this.responseText = calls === 1
          ? 'null'
          : JSON.stringify({
              messageId: 42, fileId: 'file-1', channelId: '-1001', chunkSize: total,
              signature: 'sig', chunkSha256: 'abc',
            });
        this.onload?.();
      }
    }
    const originalXHR = globalThis.XMLHttpRequest;
    (globalThis as any).XMLHttpRequest = FakeXHR;
    const progressSeen: number[] = [];
    try {
      const ref: any = await uploadService.uploadToTelegram(
        new File(['x'.repeat(1000)], 'foto.jpg', { type: 'image/jpeg' }),
        (progress) => progressSeen.push(progress),
        '00000000-0000-4000-8000-000000000001');
      expect(calls).toBe(2);
      expect(ref.chunks[0].messageId).toBe(42);
      // Progress moved through the middle, not only 0% -> done.
      expect(progressSeen.some((v) => v > 0.2 && v < 0.9)).toBe(true);
    } finally {
      (globalThis as any).XMLHttpRequest = originalXHR;
      (supabase.auth as any).getSession = originalGetSession;
    }
  }, 20000);
});
