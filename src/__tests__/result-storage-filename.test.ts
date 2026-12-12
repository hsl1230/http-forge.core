import { describe, expect, it } from 'vitest';
import { buildResultFileName } from '../infrastructure/test-suite/result-storage';
import { sanitizeName } from '../utils/helpers';

describe('buildResultFileName', () => {
  it('uses the same request-id sanitization as the result writer', () => {
    const requestId = 'get:T7:T2:1:5/menu/menuzone';
    expect(buildResultFileName(112, 1, requestId)).toBe(
      `result-000112-iter-0001-${sanitizeName(requestId)}.json`,
    );
  });

  it('keeps already-safe request ids unchanged', () => {
    expect(buildResultFileName(7, 2, 'auth_login')).toBe('result-000007-iter-0002-auth_login.json');
  });
});
