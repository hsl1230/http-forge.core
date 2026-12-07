import { describe, expect, it } from 'vitest';
import { proposeAssertionRepair } from '../../infrastructure/ai/assertion-repair';
import type { IAiProvider } from '../../infrastructure/ai/ai-provider';

const validScript = `pm.test('status is 200', () => { pm.response.to.have.status(200); });`;

function provider(response: string): IAiProvider {
  return { complete: async () => response };
}

const request = {
  currentScript: `pm.test('status is 201', () => { pm.response.to.have.status(201); });`,
  request: { name: 'Create user', method: 'POST', url: 'https://api.example.com/users' },
  response: { status: 200, body: '{"id":"u1"}' },
  failedAssertions: [{ name: 'status is 201', message: 'expected 201 but got 200' }],
};

describe('proposeAssertionRepair', () => {
  it('builds a valid proposal from model JSON', async () => {
    const proposal = await proposeAssertionRepair(
      provider(JSON.stringify({ script: validScript, rationale: 'align status', evidence: ['observed 200'] })),
      request,
    );

    expect(proposal.kind).toBe('assertions');
    expect(proposal.artifact).toBe(validScript);
    expect(proposal.validation.valid).toBe(true);
    expect(proposal.evidence).toEqual(expect.arrayContaining([
      'request:POST https://api.example.com/users',
      'response-status:200',
      'failed-assertion:status is 201',
      'observed 200',
    ]));
    expect(proposal.preview).toContain('1 failed assertion');
    expect(proposal.warnings.join(' ')).toContain('align status');
  });

  it('rejects a syntactically invalid repair', async () => {
    const proposal = await proposeAssertionRepair(
      provider(JSON.stringify({ script: `pm.test('broken', () => {` })),
      request,
    );

    expect(proposal.validation.valid).toBe(false);
    expect(proposal.validation.fatal.length).toBe(1);
  });

  it('falls back to a fenced script when the model does not return JSON', async () => {
    const proposal = await proposeAssertionRepair(
      provider('Here is the fix:\n```js\n' + validScript + '\n```'),
      request,
    );

    expect(proposal.artifact).toBe(validScript);
    expect(proposal.validation.valid).toBe(true);
  });

  it('surfaces recorded-response assertion failures as warnings', async () => {
    const proposal = await proposeAssertionRepair(provider(JSON.stringify({ script: validScript })), request, {
      assertionRunner: () => ({
        passed: [],
        failed: [{ name: 'status is 200', error: 'expected 200 but got 500' }],
      }),
    });

    expect(proposal.validation.valid).toBe(true);
    expect(proposal.validation.warnings.join(' ')).toContain('expected 200 but got 500');
  });
});
