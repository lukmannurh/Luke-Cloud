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
