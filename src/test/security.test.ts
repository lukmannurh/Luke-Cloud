import { describe, it, expect } from 'vitest';
import { channelForFile, formatBotChatId, rateLimited, KNOWN_CHANNELS, FALLBACK_CHANNEL } from '../../api/_lib';

describe('server storage helpers', () => {
  it('routes known extensions to their channels', () => {
    expect(channelForFile('photo.JPG')).toBe('-1004359856680');
    expect(channelForFile('movie.mkv')).toBe('-1004381141913');
    expect(channelForFile('doc.pdf')).toBe('-1004398954359');
    expect(channelForFile('archive.zip')).toBe('-1004477097252');
  });

  it('falls back to Cloud Storage 101 for unknown types', () => {
    expect(channelForFile('data.bin')).toBe(FALLBACK_CHANNEL);
    expect(channelForFile('noext')).toBe(FALLBACK_CHANNEL);
    expect(channelForFile('setup.exe')).toBe('-1004477097252');
    expect(channelForFile('photo.heic')).toBe('-1004359856680');
    expect(channelForFile('clip.mov')).toBe('-1004381141913');
    expect(channelForFile('notes.md')).toBe('-1004398954359');
  });

  it('routes by mime type when present', () => {
    expect(channelForFile('file', 'image/png')).toBe('-1004359856680');
    expect(channelForFile('file', 'video/mp4')).toBe('-1004381141913');
    expect(channelForFile('file', 'application/zip')).toBe('-1004477097252');
    expect(channelForFile('file', 'application/pdf')).toBe('-1004398954359');
  });

  it('formats bot chat ids with -100 prefix', () => {
    expect(formatBotChatId('-4405764561')).toBe('-1004405764561');
    expect(formatBotChatId('-1004405764561')).toBe('-1004405764561');
    expect(formatBotChatId('123456')).toBe('123456');
  });

  it('notify allowlist contains storage and admin channels only', () => {
    expect(KNOWN_CHANNELS.has('-1004405764561')).toBe(true);
    expect(KNOWN_CHANNELS.has('-1009999999999')).toBe(false);
  });

  it('rate limiter blocks after the limit', () => {
    const key = `test-${Date.now()}`;
    expect(rateLimited(key, 2, 60_000)).toBe(false);
    expect(rateLimited(key, 2, 60_000)).toBe(false);
    expect(rateLimited(key, 2, 60_000)).toBe(true);
  });
});

import { signChunk, verifyChunkSignature, chunkAuthorized, isStorageChannel } from '../../api/_lib';

describe('chunk reference authorization', () => {
  process.env.CHUNK_SIGNING_SECRET = 'unit-test-signing-secret';
  const owner = 'user-owner';
  const chunk = {
    channelId: '-1004398954359',
    messageId: 4242,
    fileId: 'file-abc',
    partIndex: 0,
  };

  it('accepts a server-signed chunk for its owner only', () => {
    const signature = signChunk(owner, chunk);
    expect(signature).not.toBe('');
    expect(verifyChunkSignature(owner, chunk, signature)).toBe(true);
    expect(verifyChunkSignature('user-attacker', chunk, signature)).toBe(false);
    expect(chunkAuthorized(owner, { ...chunk, signature }, [])).toBe(true);
    // Copied into the attacker's own node: signer != node owner.
    expect(chunkAuthorized('user-attacker', { ...chunk, signature }, [])).toBe(false);
  });

  it('rejects forged raw_ref chunk identities', () => {
    expect(chunkAuthorized(owner, chunk, [])).toBe(false);
    expect(chunkAuthorized(owner, { ...chunk, signature: 'forged' }, [])).toBe(false);
    const signature = signChunk(owner, chunk);
    expect(chunkAuthorized(owner, { ...chunk, messageId: 9999, signature }, [])).toBe(false);
    expect(chunkAuthorized(owner, { ...chunk, fileId: 'other', signature }, [])).toBe(false);
  });

  it('accepts legacy backfill registry rows, rejects direct-registered rows', () => {
    const legacy = { channelId: chunk.channelId, messageId: 777, partIndex: 0 };
    const backfill = [{
      part_index: 0, channel_id: chunk.channelId, message_id: 777,
      file_id: null, chunk_size: 10, signature: null,
      source: 'backfill', user_id: owner,
    }];
    expect(chunkAuthorized(owner, legacy, backfill)).toBe(true);
    expect(chunkAuthorized('user-attacker', legacy, backfill)).toBe(false);
    const direct = [{ ...backfill[0], source: 'upload', signature: 'forged' }];
    expect(chunkAuthorized(owner, legacy, direct)).toBe(false);
    const signedUpload = [{
      ...backfill[0], source: 'upload', message_id: chunk.messageId,
      file_id: chunk.fileId, signature: signChunk(owner, chunk),
    }];
    expect(chunkAuthorized(owner, chunk, signedUpload)).toBe(true);
  });

  it('enforces the storage channel allowlist', () => {
    expect(isStorageChannel('-1004398954359')).toBe(true);
    expect(isStorageChannel('-1004405764561')).toBe(false); // admin channel
    expect(isStorageChannel('-1009999999999')).toBe(false);
    const signature = signChunk(owner, { ...chunk, channelId: '-1009999999999' });
    expect(chunkAuthorized(owner, { ...chunk, channelId: '-1009999999999', signature }, [])).toBe(false);
  });
});
