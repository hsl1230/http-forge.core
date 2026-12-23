import { describe, expect, it } from 'vitest';
import { comparePersistedRuns } from '../infrastructure/analysis/run-comparison';
import { buildResultFileName, type FullResultDetails, type ResultSummary, type RunManifest } from '../infrastructure/test-suite/result-storage';

function summary(index: number, requestId: string, passed: boolean, status: number, duration: number, failedAssertions: number): ResultSummary {
  return {
    i: index,
    it: 1,
    n: requestId.toUpperCase(),
    m: 0,
    s: status,
    d: duration,
    p: passed,
    ap: passed ? 1 : 0,
    af: failedAssertions,
    r: requestId,
    e: passed ? null : 'request failed',
  };
}

function manifest(runId: string, failed: number): RunManifest {
  return {
    version: '1',
    runId,
    suiteId: 'payments-suite',
    suiteName: 'Payments',
    targetType: 'suite',
    targetName: 'Payments',
    environment: 'test',
    startTime: runId === 'baseline' ? '2026-01-01T00:00:00Z' : '2026-01-02T00:00:00Z',
    status: 'completed',
    config: { iterations: 1, delayBetweenRequests: 0, stopOnError: false },
    stats: {
      totalRequests: 2, passed: 2 - failed, failed, warned: 0, skipped: 0,
      totalDuration: runId === 'baseline' ? 200 : 450,
      avgDuration: 100, minDuration: 50, maxDuration: 200,
    },
    requestStats: {},
    totalIndexPages: 1,
    indexPageSize: 100,
  };
}

function detail(requestId: string, status: number, duration: number, passed: boolean, responseBody: unknown): FullResultDetails {
  return {
    index: requestId === 'login' ? 1 : 2,
    iteration: 1,
    requestId,
    name: requestId.toUpperCase(),
    method: 'GET',
    url: `https://example.test/${requestId}`,
    status,
    statusText: 'OK',
    duration,
    passed,
    timestamp: 1,
    request: { method: 'GET', url: `https://example.test/${requestId}`, headers: {}, query: {}, params: {}, body: { type: 'none', content: undefined } },
    response: { headers: {}, body: responseBody },
    assertions: passed ? [{ name: 'has expected status', passed: true, message: null }] : [{ name: 'has expected status', passed: false, message: null }],
    error: passed ? null : 'private error detail',
  };
}

function createStorage() {
  const manifests = { baseline: manifest('baseline', 0), current: manifest('current', 1) };
  const summaries: Record<string, ResultSummary[]> = {
    baseline: [summary(1, 'login', true, 200, 100, 0), summary(2, 'profile', true, 200, 100, 0)],
    current: [summary(1, 'login', false, 500, 350, 1), summary(2, 'profile', true, 200, 100, 0)],
  };
  let detailReads = 0;
  return {
    storage: {
      getManifest: async (_suiteId: string, runId: string) => manifests[runId as keyof typeof manifests],
      getIndexPage: async (_suiteId: string, runId: string) => ({ page: 1, startIndex: 0, count: 2, summaries: summaries[runId] }),
      getResultDetails: async (_suiteId: string, runId: string, file: string) => {
        const key = `${runId}:${file}`;
        const byRun = runId === 'baseline'
          ? { login: detail('login', 200, 100, true, { token: 'baseline-private-value' }), profile: detail('profile', 200, 100, true, { id: 1 }) }
          : { login: detail('login', 500, 350, false, { token: 'current-private-value' }), profile: detail('profile', 200, 100, true, { id: 1, state: 'active' }) };
        detailReads += 1;
        const request = file.includes('login') ? 'login' : 'profile';
        if (!byRun[request]) throw new Error(key);
        return byRun[request];
      },
    } as never,
    getDetailReads: () => detailReads,
  };
}

describe('comparePersistedRuns', () => {
  it('finds outcome and response-shape changes with value-safe evidence', async () => {
    const fixture = createStorage();
    const comparison = await comparePersistedRuns(fixture.storage, {
      suiteId: 'payments-suite', baselineRunId: 'baseline', currentRunId: 'current',
    });

    expect(comparison.outcomes).toMatchObject({ newlyFailing: 1, fixed: 0, stillFailing: 0, changed: 2 });
    expect(comparison.requestDiffs).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'newly_failing', statusChanged: { from: 200, to: 500 }, responseShapeChanged: false }),
      expect.objectContaining({ kind: 'changed', responseShapeChanged: true }),
    ]));
    expect(JSON.stringify(comparison)).not.toContain('baseline-private-value');
    expect(JSON.stringify(comparison)).not.toContain('current-private-value');
    expect(JSON.stringify(comparison)).not.toContain('private error detail');
    expect(comparison.flakiness.note).toContain('cannot establish flakiness');
    expect(fixture.getDetailReads()).toBe(4);
  });

  it('paginates changed requests and rejects incompatible run scopes', async () => {
    const fixture = createStorage();
    const page = await comparePersistedRuns(fixture.storage, {
      suiteId: 'payments-suite', baselineRunId: 'baseline', currentRunId: 'current', offset: 1, limit: 1,
    });
    expect(page).toMatchObject({ truncated: false, page: { offset: 1, shown: 1, total: 2, truncated: false } });
    await expect(comparePersistedRuns(fixture.storage, {
      suiteId: 'payments-suite', baselineRunId: 'baseline', currentRunId: 'baseline',
    })).rejects.toMatchObject({ code: 'VALIDATION' });
  });
});
