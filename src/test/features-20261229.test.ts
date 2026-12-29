import { describe, it, expect } from 'vitest';
import { gunzipSync } from 'zlib';
import type { VFSNode } from '../types';
import {
  fileTypeOf, filterNodes, FILE_TYPE_FILTERS,
} from '../lib/file-categories';
import {
  thumbnailEligible, thumbnailSize, ConcurrencyLimiter,
  THUMBNAIL_MAX_BYTES, THUMBNAIL_CONCURRENCY,
} from '../lib/thumbnail';
import {
  shouldSyncPoll, syncDue, SYNC_POLL_INTERVAL_MS, SYNC_MIN_GAP_MS,
} from '../lib/sync-poll';
import { UPLOAD_CONCURRENCY } from '../lib/services/upload.service';
import { DOWNLOAD_CONCURRENCY, SEGMENT_BYTES } from '../lib/services/download.service';
import { translations } from '../lib/preferences';
import { usernameConfirmed, dedupeChunks } from '../../api/_account';
import { stripSecrets, chooseBackupPayload, backupFilename } from '../../api/_backup';

const node = (name: string, extra: Partial<VFSNode> = {}): VFSNode => ({
  id: name, name, type: 'file', path: `/${name}`, parentId: null,
  size: 1024, ...extra,
});

describe('file type filter', () => {
  it('buckets by extension and MIME', () => {
    expect(fileTypeOf('foto.JPG')).toBe('image');
    expect(fileTypeOf('film.mkv')).toBe('video');
    expect(fileTypeOf('lagu.mp3')).toBe('audio');
    expect(fileTypeOf('surat.pdf')).toBe('document');
    expect(fileTypeOf('data.zip')).toBe('archive');
    expect(fileTypeOf('setup.exe')).toBe('other');
    expect(fileTypeOf('tanpa-ekstensi')).toBe('other');
    expect(fileTypeOf('.env')).toBe('other');
    // MIME wins over a misleading extension; octet-stream says nothing.
    expect(fileTypeOf('rekaman.ogg', 'audio/ogg')).toBe('audio');
    expect(fileTypeOf('rekaman.ogg', 'video/ogg')).toBe('video');
    expect(fileTypeOf('foto.bin', 'image/png')).toBe('image');
    expect(fileTypeOf('foto.jpg', 'application/octet-stream')).toBe('image');
  });

  it('filter + search compose; folders only under all', () => {
    const nodes = [
      node('kucing.jpg'), node('anjing.png'), node('kucing.mp4'),
      node('musik.mp3'), { ...node('kucing-folder'), type: 'folder' as const },
    ];
    expect(filterNodes(nodes, 'all')).toHaveLength(5);
    expect(filterNodes(nodes, 'image').map((n) => n.name))
      .toEqual(['kucing.jpg', 'anjing.png']);
    expect(filterNodes(nodes, 'image', 'kucing').map((n) => n.name))
      .toEqual(['kucing.jpg']);
    expect(filterNodes(nodes, 'video', 'kucing').map((n) => n.name))
      .toEqual(['kucing.mp4']);
    expect(filterNodes(nodes, 'archive')).toEqual([]);
    expect(FILE_TYPE_FILTERS).toEqual(
      ['all', 'image', 'video', 'audio', 'document', 'archive', 'other']);
  });

  it('has ID + EN labels for every filter', () => {
    for (const lang of ['id', 'en'] as const) {
      for (const key of ['filterAll', 'filterImage', 'filterVideo', 'filterAudio',
        'filterDocument', 'filterArchive', 'filterOther'] as const) {
        expect(translations[lang][key], `${lang}.${key}`).toBeTruthy();
      }
    }
    expect(translations.id.filterAll).toBe('Semua');
    expect(translations.id.filterArchive).toBe('Arsip');
    // No missing keys in either language.
    expect(Object.keys(translations.id).sort())
      .toEqual(Object.keys(translations.en).sort());
  });
});

describe('thumbnails', () => {
  it('only small plain decodable images are eligible', () => {
    expect(thumbnailEligible(node('a.jpg'))).toBe(true);
    expect(thumbnailEligible(node('a.png', { size: THUMBNAIL_MAX_BYTES }))).toBe(true);
    expect(thumbnailEligible(node('a.png', { size: THUMBNAIL_MAX_BYTES + 1 }))).toBe(false);
    expect(thumbnailEligible(node('a.mp4'))).toBe(false);
    expect(thumbnailEligible(node('a.svg'))).toBe(false);
    expect(thumbnailEligible(node('a.heic'))).toBe(false);
    expect(thumbnailEligible(node('a.jpg', { size: 0 }))).toBe(false);
    expect(thumbnailEligible({ ...node('folder'), type: 'folder' })).toBe(false);
    expect(thumbnailEligible(node('a.jpg', {
      rawRef: { encryption: { originalSize: 1024 } },
    } as any))).toBe(false);
  });

  it('thumbnailSize fits the box and never upscales', () => {
    expect(thumbnailSize(4000, 3000)).toEqual({ width: 384, height: 288 });
    expect(thumbnailSize(100, 50)).toEqual({ width: 100, height: 50 });
    expect(thumbnailSize(0, 0)).toEqual({ width: 384, height: 384 });
  });

  it('limiter caps parallel work', async () => {
    const limiter = new ConcurrencyLimiter(THUMBNAIL_CONCURRENCY);
    let running = 0;
    let peak = 0;
    await Promise.all(Array.from({ length: 10 }, () => limiter.run(async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running -= 1;
    })));
    expect(peak).toBe(THUMBNAIL_CONCURRENCY);
    expect(limiter.active).toBe(0);
  });
});

describe('sync polling policy', () => {
  it('polls only when visible, online, idle and not data-saver', () => {
    const base = { visible: true, online: true, uploading: false };
    expect(shouldSyncPoll(base)).toBe(true);
    expect(shouldSyncPoll({ ...base, visible: false })).toBe(false);
    expect(shouldSyncPoll({ ...base, online: false })).toBe(false);
    expect(shouldSyncPoll({ ...base, uploading: true })).toBe(false);
    expect(shouldSyncPoll({ ...base, saveData: true })).toBe(false);
    expect(SYNC_POLL_INTERVAL_MS).toBe(20_000);
  });

  it('min gap stops focus flapping from spamming', () => {
    expect(syncDue(0, SYNC_MIN_GAP_MS)).toBe(true);
    expect(syncDue(1000, 1000 + SYNC_MIN_GAP_MS - 1)).toBe(false);
  });
});

describe('transfer parallelism', () => {
  it('upload and download run 4-way with bounded memory', () => {
    expect(UPLOAD_CONCURRENCY).toBe(4);
    expect(DOWNLOAD_CONCURRENCY).toBe(4);
    // Prefetch window stays ~16 MB for low-RAM phones.
    expect(DOWNLOAD_CONCURRENCY * SEGMENT_BYTES).toBe(16 * 1024 * 1024);
  });
});

describe('account deletion helpers', () => {
  it('username confirmation is case-insensitive and strict', () => {
    expect(usernameConfirmed('lukman', 'lukman', 'lukman@x.id')).toBe(true);
    expect(usernameConfirmed('  Lukman ', 'lukman', null)).toBe(true);
    expect(usernameConfirmed('lukman', 'other', 'lukman@x.id')).toBe(true);
    expect(usernameConfirmed('bukan', 'lukman', 'lukman@x.id')).toBe(false);
    expect(usernameConfirmed('', 'lukman', 'lukman@x.id')).toBe(false);
    expect(usernameConfirmed(null, null, null)).toBe(false);
  });

  it('shared chunk messages are deleted once', () => {
    const chunks = [
      { partIndex: 0, chunkSize: 10, channelId: '-1001', messageId: 5 },
      { partIndex: 0, chunkSize: 10, channelId: '-1001', messageId: 5 },
      { partIndex: 1, chunkSize: 10, channelId: '-1001', messageId: 6 },
      { partIndex: 2, chunkSize: 10, channelId: '-1002', messageId: 5 },
      { partIndex: 3, chunkSize: 10, channelId: '-1001' },
    ];
    expect(dedupeChunks(chunks as any)).toHaveLength(3);
  });
});

describe('metadata backup payload', () => {
  it('strips secrets at any depth, keeps metadata', () => {
    const out: any = stripSecrets({
      nodes: [{ id: '1', raw_ref: { chunks: [{ messageId: 5, signature: 'x' }] } }],
      token_hash: 'abc',
      nested: { password: 'p', keep: 1 },
    });
    expect(out.nodes[0].raw_ref.chunks[0]).toEqual({ messageId: 5 });
    expect(out.token_hash).toBeUndefined();
    expect(out.nested).toEqual({ keep: 1 });
  });

  it('small backup is plain JSON, filename carries the date', () => {
    const payload = chooseBackupPayload(
      { nodes: [] }, new Date('2026-12-29T00:00:00Z'));
    expect(payload.gzipped).toBe(false);
    expect(payload.filename).toBe('luke-cloud-metadata-2026-12-29.json');
    expect(JSON.parse(payload.body.toString('utf8'))).toEqual({ nodes: [] });
    expect(backupFilename(new Date('2026-12-29T00:00:00Z'), true))
      .toBe('luke-cloud-metadata-2026-12-29.json.gz');
  });

  it('large backup is gzipped and round-trips', () => {
    const big = { nodes: Array.from({ length: 4000 }, (_, i) => ({
      id: String(i), name: `file-${i}-${'x'.repeat(6000)}`,
    })) };
    const payload = chooseBackupPayload(big, new Date('2026-12-29T00:00:00Z'));
    expect(payload.gzipped).toBe(true);
    expect(payload.body.length).toBeLessThan(payload.jsonBytes);
    expect(JSON.parse(gunzipSync(payload.body).toString('utf8')).nodes)
      .toHaveLength(4000);
  });
});
