import { describe, expect, it } from 'vitest';
import { buildRunFailureEvidence, buildRunFailureEvidencePage } from '../infrastructure/analysis/run-evidence';

describe('run failure evidence', () => {
  it('builds stable request evidence with body shape but no body values', () => {
    const input = {
      requestId: 'create-user',
      name: 'Create user',
      iteration: 2,
      method: 'POST',
      url: 'https://api.example.test/users?access_token=query-secret',
      requestHeaders: { Authorization: 'header-secret', 'content-type': 'application/json' },
      requestBody: { email: 'person@example.test', password: 'body-secret' },
      status: 422,
      duration: '21ms',
      headers: { 'content-type': 'application/json', 'set-cookie': 'cookie-secret' },
      body: { error: 'validation failed', details: [{ field: 'email', value: 'response-secret' }] },
      failedTests: [{ name: 'Response has accepted status' }],
    };

    const first = buildRunFailureEvidence(input);
    const second = buildRunFailureEvidence(input);

    expect(first).toEqual(second);
    expect(first).toMatchObject({
      request: {
        method: 'POST',
        headers: { names: ['Authorization', 'content-type'], truncated: false, total: 2 },
        body: { truncated: false },
      },
      response: { status: 422, duration: '21ms' },
      failedAssertions: { names: ['Response has accepted status'], truncated: false, total: 1 },
    });
    expect(first.evidenceId).toMatch(/^ev_create-user_[a-z0-9]+_2$/);
    expect(first.request.url).not.toContain('query-secret');
    const serialized = JSON.stringify(first);
    for (const secret of ['header-secret', 'body-secret', 'cookie-secret', 'response-secret', 'person@example.test']) {
      expect(serialized).not.toContain(secret);
    }
    expect(first.request.body?.fields).toContainEqual({ path: '$.password', type: 'string' });
  });

  it('bounds fields and pages with explicit truncation metadata', () => {
    const wideBody = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [`field${index}`, index]));
    const evidence = buildRunFailureEvidence({
      requestId: 'wide', name: 'Wide response', body: wideBody,
    });
    const page = buildRunFailureEvidencePage([
      { requestId: 'one', name: 'One' },
      { requestId: 'two', name: 'Two' },
    ], 1);

    expect(evidence.response.body?.fields).toHaveLength(32);
    expect(evidence.response.body?.truncated).toBe(true);
    expect(page).toMatchObject({ shown: 1, total: 2, truncated: true });
    const wideHeaders = buildRunFailureEvidence({
      requestId: 'headers', name: 'Many headers',
      requestHeaders: Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`x-header-${index}`, 'ignored'])),
      failedTests: Array.from({ length: 22 }, (_, index) => ({ name: `assertion-${index}` })),
    });
    expect(wideHeaders.request.headers).toMatchObject({ truncated: true, total: 40 });
    expect(wideHeaders.failedAssertions).toMatchObject({ truncated: true, total: 22 });

    const longKeys = Object.fromEntries(Array.from({ length: 32 }, (_, index) => [`k${index}${'x'.repeat(160)}`, 'value']));
    const largePage = buildRunFailureEvidencePage(Array.from({ length: 50 }, (_, index) => ({
      requestId: `large-${index}`,
      name: `Large ${index}`,
      requestBody: longKeys,
      body: longKeys,
    })));
    expect(largePage.shown).toBeLessThan(50);
    expect(largePage.truncated).toBe(true);
  });
});
