import { describe, expect, it } from 'vitest';
import {
  classifyRequestFailure,
  classifyRunFailures,
  type RunDiagnosticResult,
} from '../infrastructure/analysis/run-diagnostics';

function requestResult(overrides: Partial<RunDiagnosticResult> = {}): RunDiagnosticResult {
  return {
    requestId: 'request-1',
    name: 'Get resource',
    iteration: 1,
    passed: false,
    assertions: [],
    ...overrides,
  };
}

describe('run failure diagnostics', () => {
  it('returns no diagnosis for a passing request', () => {
    expect(classifyRequestFailure(requestResult({ passed: true, status: 200 }))).toBeUndefined();
  });

  it('classifies unresolved request variables without returning their values', () => {
    const result = classifyRequestFailure(requestResult({
      url: 'https://api.example.test/{{apiToken}}/items',
    }));

    expect(result).toMatchObject({
      category: 'environment',
      confidence: 'high',
      reasonCode: 'UNRESOLVED_CONFIGURATION',
      evidence: [{ path: 'request.url' }],
    });
    expect(JSON.stringify(result)).not.toContain('apiToken');
  });

  it('classifies authentication responses from status evidence', () => {
    expect(classifyRequestFailure(requestResult({ status: 401 }))).toMatchObject({
      category: 'auth',
      confidence: 'high',
      evidence: [{ path: 'response.status' }],
    });
  });

  it('classifies retryable HTTP and network failures as transient', () => {
    expect(classifyRequestFailure(requestResult({ status: 503 }))).toMatchObject({
      category: 'transient',
      confidence: 'medium',
      reasonCode: 'TRANSIENT_FAILURE_SIGNAL',
    });
    expect(classifyRequestFailure(requestResult({ error: 'ETIMEDOUT', status: undefined }))).toMatchObject({
      category: 'transient',
      evidence: [{ path: 'error' }],
    });
  });

  it('classifies other response-less execution errors as transport failures', () => {
    expect(classifyRequestFailure(requestResult({ error: 'Connection refused' }))).toMatchObject({
      category: 'transport',
      confidence: 'high',
      reasonCode: 'REQUEST_TRANSPORT_FAILURE',
    });
  });

  it('classifies non-transient server responses as server failures', () => {
    expect(classifyRequestFailure(requestResult({ status: 500 }))).toMatchObject({
      category: 'server',
      confidence: 'high',
      evidence: [{ path: 'response.status' }],
    });
  });

  it('classifies explicit schema assertions as contract failures', () => {
    expect(classifyRequestFailure(requestResult({
      status: 200,
      iteration: 3,
      assertions: [{ name: 'Response schema', passed: false, message: 'required field missing' }],
    }))).toMatchObject({
      iteration: 3,
      category: 'contract',
      confidence: 'medium',
      evidence: [{ path: 'assertions[0]', assertionIndex: 0 }],
    });
  });

  it('classifies other failed assertions without exposing assertion messages', () => {
    const result = classifyRequestFailure(requestResult({
      status: 200,
      assertions: [{ name: 'id matches expected value', passed: false, message: 'actual id was private-value' }],
    }));

    expect(result).toMatchObject({ category: 'assertion', confidence: 'high' });
    expect(JSON.stringify(result)).not.toContain('private-value');
  });

  it('leaves ambiguous client errors unknown with low confidence', () => {
    expect(classifyRequestFailure(requestResult({ status: 404 }))).toMatchObject({
      category: 'unknown',
      confidence: 'low',
      reasonCode: 'INSUFFICIENT_FAILURE_EVIDENCE',
    });
  });

  it('classifies persisted result shapes and preserves run order', () => {
    const result = classifyRunFailures([
      requestResult({ requestId: 'auth', status: 403 }),
      requestResult({ requestId: 'ok', passed: true, status: 200 }),
      requestResult({ requestId: 'server', status: 500 }),
    ]);

    expect(result.map(({ requestId, category }) => [requestId, category])).toEqual([
      ['auth', 'auth'],
      ['server', 'server'],
    ]);

    const persistedShape: RunDiagnosticResult = {
      requestId: 'persisted',
      name: 'Stored request',
      iteration: 2,
      passed: false,
      status: 200,
      request: { url: 'https://api.example.test/items', headers: {}, body: { type: 'json', content: {} } },
      assertions: [{ name: 'body check', passed: false }],
    };
    expect(classifyRequestFailure(persistedShape)).toMatchObject({
      requestId: 'persisted',
      iteration: 2,
      category: 'assertion',
    });
  });
});
