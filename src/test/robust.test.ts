import { describe, it, expect, vi } from 'vitest';
import {
  usernameProblem, passwordProblem, cleanDisplayName, cleanNodeName,
  classifyAuthError, isNetworkError, fetchWithTimeout, withTimeout,
} from '../lib/robust';

describe('username validation', () => {
  it('rejects emoji, spaces, dots and overlong names', () => {
    expect(usernameProblem('lukman🔥')).toBe('usernamePattern');
    expect(usernameProblem('nama saya')).toBe('usernamePattern');
    expect(usernameProblem('a.b')).toBe('usernamePattern');
    expect(usernameProblem('a'.repeat(33))).toBe('usernamePattern');
    expect(usernameProblem('ab')).toBe('usernameTooShort');
    expect(usernameProblem('')).toBe('usernameTooShort');
  });
  it('accepts normal usernames', () => {
    expect(usernameProblem('lukman_777')).toBeNull();
    expect(usernameProblem('ABC')).toBeNull();
  });
});

describe('password validation', () => {
  it('rejects spaces-only and short passwords', () => {
    expect(passwordProblem('        ')).toBe('passwordSpaces');
    expect(passwordProblem(' \t ')).toBe('passwordSpaces');
    expect(passwordProblem('short')).toBe('passwordTooShort');
    expect(passwordProblem('')).toBe('passwordTooShort');
  });
  it('rejects passwords past the 72-byte bcrypt limit', () => {
    expect(passwordProblem('a'.repeat(73))).toBe('passwordTooLong');
    expect(passwordProblem('🔥'.repeat(19))).toBe('passwordTooLong');
  });
  it('accepts a normal password with spaces inside', () => {
    expect(passwordProblem('kata sandi kuat')).toBeNull();
  });
});

describe('name cleaning', () => {
  it('caps a 5000-word display name', () => {
    const huge = 'kata '.repeat(5000);
    expect(cleanDisplayName(huge).length).toBeLessThanOrEqual(60);
    expect(cleanDisplayName('  Lukman   Nurhakim ')).toBe('Lukman Nurhakim');
  });
  it('strips path separators and caps node names at 255', () => {
    expect(cleanNodeName('a/b\\c')).toBe('a b c');
    expect(cleanNodeName('..')).toBe('');
    expect(cleanNodeName('   ')).toBe('');
    expect(cleanNodeName('x'.repeat(1000)).length).toBe(255);
    expect(cleanNodeName('Foto 🔥 keluarga.jpg')).toBe('Foto 🔥 keluarga.jpg');
  });
});

describe('auth error classification', () => {
  it('never surfaces raw database errors', () => {
    expect(classifyAuthError('duplicate key value violates unique constraint "user_username_key"'))
      .toBe('usernameTaken');
    expect(classifyAuthError('User already registered')).toBe('usernameTaken');
    expect(classifyAuthError('Cannot read properties of undefined')).toBe('authFailed');
    expect(classifyAuthError('')).toBe('authFailed');
    expect(classifyAuthError('Invalid login credentials')).toBe('signInFailed');
    expect(classifyAuthError('Failed to fetch')).toBe('networkError');
    expect(classifyAuthError('invite code invalid')).toBe('inviteInvalid');
  });
  it('detects network errors', () => {
    expect(isNetworkError(new Error('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new Error('timeout'))).toBe(true);
    expect(isNetworkError(new Error('permission denied'))).toBe(false);
  });
});

describe('timeouts', () => {
  it('fetchWithTimeout rejects a hanging request', async () => {
    vi.stubGlobal('fetch', (_input: any, init: any) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
      }));
    await expect(fetchWithTimeout('/api/x', {}, 20)).rejects.toThrow('timeout');
    vi.unstubAllGlobals();
  });
  it('withTimeout rejects a hanging promise', async () => {
    await expect(withTimeout(new Promise(() => {}), 20)).rejects.toThrow('timeout');
    await expect(withTimeout(Promise.resolve(7), 1000)).resolves.toBe(7);
  });
});

import { chunkDocumentName } from '../../api/storage/upload';
describe('telegram chunk naming', () => {
  it('single chunk keeps the real name', () => {
    expect(chunkDocumentName('FOTO.jpg', 0, 1)).toBe('FOTO.jpg');
    expect(chunkDocumentName('BNSP Data Analyst.pdf', 0, 1)).toBe('BNSP Data Analyst.pdf');
  });
  it('multi chunk keeps the real extension readable', () => {
    expect(chunkDocumentName('video.mp4', 0, 3)).toBe('video.part0.mp4');
    expect(chunkDocumentName('video.mp4', 2, 3)).toBe('video.part2.mp4');
    expect(chunkDocumentName('arsip', 1, 2)).toBe('arsip.part1');
    expect(chunkDocumentName('.hidden', 0, 2)).toBe('.hidden.part0');
  });
});
