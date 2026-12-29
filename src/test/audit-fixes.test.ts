import { describe, it, expect } from 'vitest';
import { uniqueCopyName, friendlyError } from '../lib/robust';
import { translations } from '../lib/preferences';
import { adminErrorCode } from '../../api/admin';
import { parseChunks, authorizedChunks } from '../../api/_storage';

describe('copy naming', () => {
  it('same-parent folder copy becomes "A (1)", then "A (2)"', () => {
    expect(uniqueCopyName('A', new Set(['A']), true)).toBe('A (1)');
    expect(uniqueCopyName('A', new Set(['A', 'A (1)']), true)).toBe('A (2)');
    expect(uniqueCopyName('A', new Set(['B']), true)).toBe('A');
    // A dot in a folder name is not an extension.
    expect(uniqueCopyName('Foto 2026.12', new Set(['Foto 2026.12']), true))
      .toBe('Foto 2026.12 (1)');
  });
  it('file copy keeps the extension at the end', () => {
    expect(uniqueCopyName('foto.jpg', new Set(['foto.jpg']), false))
      .toBe('foto (1).jpg');
    expect(uniqueCopyName('arsip.tar.gz', new Set(['arsip.tar.gz']), false))
      .toBe('arsip.tar (1).gz');
  });
});

describe('friendly errors', () => {
  it('raw DB/provider text becomes the fallback', () => {
    expect(friendlyError(new Error('duplicate key violates unique constraint'), 'Gagal'))
      .toEqual({ text: 'Gagal' });
    expect(friendlyError(new Error('JWT expired'), 'Gagal')).toEqual({ text: 'Gagal' });
    expect(friendlyError(new Error(''), 'Gagal')).toEqual({ text: 'Gagal' });
  });
  it('network errors map to the network key', () => {
    expect(friendlyError(new Error('Failed to fetch'), 'Gagal'))
      .toEqual({ key: 'networkError' });
  });
  it('already-friendly service messages pass through', () => {
    expect(friendlyError(new Error('Folder tidak ditemukan.'), 'Gagal'))
      .toEqual({ text: 'Folder tidak ditemukan.' });
  });
});

describe('admin error mapping', () => {
  it('never returns raw DB text', () => {
    expect(adminErrorCode('forbidden')).toEqual({ status: 403, error: 'forbidden' });
    expect(adminErrorCode('node not found')).toEqual({ status: 404, error: 'node_not_found' });
    expect(adminErrorCode('relation "x" does not exist at character 42'))
      .toEqual({ status: 500, error: 'admin_action_failed' });
  });
});

describe('malformed raw_ref', () => {
  it('parseChunks never throws on junk', () => {
    expect(parseChunks(null)).toEqual([]);
    expect(parseChunks('junk')).toEqual([]);
    expect(parseChunks([1, 2])).toEqual([]);
    expect(parseChunks({ chunks: 'nope' })).toEqual([]);
    expect(parseChunks({ chunks: [null, 'x', 42, { partIndex: 0, chunkSize: 5 }] }))
      .toHaveLength(1);
  });
  it('authorizedChunks returns a clean error, not a crash', () => {
    const node: any = {
      id: 'n1', user_id: 'u1', name: 'x.bin', size: 100, is_folder: false,
      is_deleted: false, telegram_channel_id: null, mime_type: null,
      raw_ref: { chunks: [null, { partIndex: 'a', chunkSize: 'b' }] },
    };
    const result = authorizedChunks(node, []);
    expect('error' in result).toBe(true);
    const node2 = { ...node, raw_ref: 'garbage' };
    expect('error' in authorizedChunks(node2 as any, [])).toBe(true);
  });
});

describe('honest labels', () => {
  it('share label says the old link stops working (ID + EN)', () => {
    expect(translations.id.shareLink).toContain('tautan lama mati');
    expect(translations.id.copyPublicLink).toContain('tautan lama mati');
    expect(translations.en.shareLink).toContain('old link stops working');
    expect(translations.en.copyPublicLink).toContain('old link stops working');
  });
  it('disabled-account text exists in both languages', () => {
    expect(translations.id.accountDisabledTitle).toBeTruthy();
    expect(translations.en.accountDisabledTitle).toBeTruthy();
    expect(Object.keys(translations.id).sort())
      .toEqual(Object.keys(translations.en).sort());
  });
});
