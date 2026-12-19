import { describe, expect, it } from 'vitest';
import type { IResultStorageService, RunManifest } from '../infrastructure/test-suite/result-storage';
import {
  classifyFlakyRequests,
  listRunHistory,
  resolveRunBaseline,
} from '../infrastructure/analysis/run-history';

function manifest(overrides: Partial<RunManifest> & { runId: string; startTime: string }): RunManifest {
  return {
    version: '1',
    suiteId: 's1',
    suiteName: 'Smoke',
    environment: 'dev',
    status: 'completed',
    config: { iterations: 1, delayBetweenRequests: 0, stopOnError: false },
    stats: { totalRequests: 1, passed: 1, failed: 0, warned: 0, skipped: 0, totalDuration: 1, avgDuration: 1, minDuration: 1, maxDuration: 1 } as never,
    requestStats: { 'Get User': { name: 'Get User', count: 1, passed: 1, failed: 0, warned: 0, totalDuration: 1, avgDuration: 1, minDuration: 1, maxDuration: 1 } as never },
    totalIndexPages: 1,
    indexPageSize: 10,
    ...overrides,
  } as RunManifest;
}

function storage(manifests: RunManifest[]): IResultStorageService {
  return { listRuns: async () => manifests } as unknown as IResultStorageService;
}

describe('D-02 baseline capture and last-green comparison', () => {
  it('infers the latest compatible green run before the current run', async () => {
    const goodOld = manifest({ runId: 'r1', startTime: '2026-12-18T10:00:00Z' });
    const bad = manifest({ runId: 'r2', startTime: '2026-12-18T11:00:00Z', stats: { ...manifest({ runId: 'x', startTime: 'x' }).stats, failed: 1 } as never });
    const goodNew = manifest({ runId: 'r3', startTime: '2026-12-18T12:00:00Z' });
    const current = manifest({ runId: 'r4', startTime: '2026-12-18T13:00:00Z' });
    const result = await resolveRunBaseline(storage([goodOld, bad, goodNew, current]), {
      suiteId: 's1', currentRunId: 'r4',
    });
    expect(result).toMatchObject({ status: 'found', baselineRunId: 'r3' });
  });

  it('reports missing and incomparable baselines deterministically', async () => {
    const current = manifest({ runId: 'r2', startTime: '2026-12-18T13:00:00Z' });
    expect(await resolveRunBaseline(storage([current]), { suiteId: 's1', currentRunId: 'r2' }))
      .toMatchObject({ status: 'missing' });

    const greenOtherEnv = manifest({ runId: 'r1', startTime: '2026-12-18T10:00:00Z', environment: 'prod' });
    expect(await resolveRunBaseline(storage([greenOtherEnv, current]), { suiteId: 's1', currentRunId: 'r2' }))
      .toMatchObject({ status: 'incomparable', reason: expect.stringContaining('configuration') });

    const greenWrongIterations = manifest({ runId: 'r0', startTime: '2026-12-18T09:00:00Z', config: { iterations: 3, delayBetweenRequests: 0, stopOnError: false } });
    expect(await resolveRunBaseline(storage([greenWrongIterations, current]), { suiteId: 's1', currentRunId: 'r2' }))
      .toMatchObject({ status: 'incomparable' });
  });
});

describe('D-03 run history and flaky classification', () => {
  it('returns history entries with baseline metadata and flaky evidence', async () => {
    const pass = (runId: string, startTime: string) => manifest({ runId, startTime });
    const fail = (runId: string, startTime: string) => manifest({
      runId, startTime,
      stats: { ...manifest({ runId: 'x', startTime: 'x' }).stats, failed: 1, passed: 0 } as never,
      requestStats: { 'Get User': { name: 'Get User', count: 1, passed: 0, failed: 1, warned: 0, totalDuration: 1, avgDuration: 1, minDuration: 1, maxDuration: 1 } as never },
    });
    const history = await listRunHistory(storage([
      fail('r1', '2026-12-18T10:00:00Z'),
      pass('r2', '2026-12-18T11:00:00Z'),
      fail('r3', '2026-12-18T12:00:00Z'),
    ]), { suiteId: 's1' });
    expect(history.total).toBe(3);
    expect(history.lastGreenRunId).toBe('r2');
    expect(history.runs[0]).toMatchObject({ runId: 'r3', environment: 'dev', baselineEligible: false });
    expect(history.flakyRequests).toHaveLength(1);
    expect(history.flakyRequests[0].requestName).toBe('Get User');
  });

  it('does not label flaky from two runs or from configuration changes', () => {
    const pass = manifest({ runId: 'r1', startTime: '2026-12-18T10:00:00Z' });
    const fail = manifest({ runId: 'r2', startTime: '2026-12-18T11:00:00Z', requestStats: { 'Get User': { name: 'Get User', count: 1, passed: 0, failed: 1 } as never } });
    expect(classifyFlakyRequests([pass, fail])).toEqual([]);

    const pass2 = manifest({ runId: 'r3', startTime: '2026-12-18T12:00:00Z', config: { iterations: 2, delayBetweenRequests: 0, stopOnError: false } });
    expect(classifyFlakyRequests([pass, fail, pass2])).toEqual([]);
  });
});
