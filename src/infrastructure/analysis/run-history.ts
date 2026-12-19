/**
 * Run-history helpers (D-02 baseline capture / D-03 flaky classification).
 *
 * Rules are deterministic:
 * - A baseline is a completed run with zero failed requests that started before
 *   the current run and shares the current run's environment, target, and
 *   runner-config fingerprint (iterations, stopOnError, delayBetweenRequests).
 * - Flakiness requires at least three comparable runs for the same suite and
 *   request; two-run changes are never labeled flaky. Comparable means the same
 *   environment and runner-config fingerprint.
 */

import type { IResultStorageService, RunManifest } from '../test-suite/result-storage';

export interface BaselineMetadata {
  status: 'found' | 'missing' | 'incomparable';
  baselineRunId?: string;
  baselineRun?: {
    runId: string;
    suiteId: string;
    environment: string;
    startTime: string;
    status: string;
    iterations: number;
  };
  currentRunId?: string;
  reason?: string;
}

export interface RunHistoryEntry {
  runId: string;
  status: string;
  environment: string;
  startTime: string;
  targetType?: string;
  targetName?: string;
  iterations: number;
  totalRequests: number;
  passed: number;
  failed: number;
  baselineEligible: boolean;
}

export interface FlakyRequestEvidence {
  requestName: string;
  runIds: string[];
  outcomes: Array<'passed' | 'failed' | 'unknown'>;
  transitions: number;
  comparableRuns: number;
  reason: string;
}

const CONFIG_KEYS = ['iterations', 'stopOnError', 'delayBetweenRequests'] as const;

function configValue(manifest: RunManifest, key: typeof CONFIG_KEYS[number]): unknown {
  return (manifest.config as unknown as Record<string, unknown> | undefined)?.[key];
}

export function runFingerprint(manifest: RunManifest): string {
  return JSON.stringify({
    environment: manifest.environment ?? '',
    targetType: manifest.targetType ?? '',
    targetName: manifest.targetName ?? '',
    config: Object.fromEntries(CONFIG_KEYS.map((key) => [key, configValue(manifest, key) ?? null])),
  });
}

export function isBaselineCompatible(current: RunManifest, candidate: RunManifest): boolean {
  return runFingerprint(current) === runFingerprint(candidate);
}

function byStartDesc(a: RunManifest, b: RunManifest): number {
  return Date.parse(b.startTime) - Date.parse(a.startTime);
}

function summarizeBaseline(manifest: RunManifest) {
  return {
    runId: manifest.runId,
    suiteId: manifest.suiteId,
    environment: manifest.environment,
    startTime: manifest.startTime,
    status: manifest.status,
    iterations: manifest.config?.iterations ?? 1,
  };
}

/**
 * Resolve an explicit baseline or infer the last compatible green run.
 */
export async function resolveRunBaseline(
  storage: IResultStorageService,
  input: { suiteId: string; currentRunId?: string; baselineRunId?: string },
): Promise<BaselineMetadata> {
  const manifests = await storage.listRuns(input.suiteId);
  const current = input.currentRunId ? manifests.find((m) => m.runId === input.currentRunId) : undefined;

  if (input.baselineRunId) {
    const explicit = manifests.find((m) => m.runId === input.baselineRunId);
    if (!explicit) return { status: 'missing', currentRunId: input.currentRunId, reason: 'Baseline run was not found for this suite.' };
    if (current && !isBaselineCompatible(current, explicit)) {
      return {
        status: 'incomparable',
        currentRunId: input.currentRunId,
        baselineRunId: explicit.runId,
        baselineRun: summarizeBaseline(explicit),
        reason: 'Baseline environment, target, or runner configuration differs from the current run.',
      };
    }
    return {
      status: 'found',
      currentRunId: input.currentRunId,
      baselineRunId: explicit.runId,
      baselineRun: summarizeBaseline(explicit),
    };
  }

  const green = manifests
    .filter((m) => m.status === 'completed' && (m.stats?.failed ?? 1) === 0)
    .filter((m) => !current || (m.runId !== current.runId && Date.parse(m.startTime) < Date.parse(current.startTime)))
    .sort(byStartDesc);

  if (green.length === 0) {
    return { status: 'missing', currentRunId: input.currentRunId, reason: 'No earlier green run exists for this suite.' };
  }
  const compatible = current ? green.find((m) => isBaselineCompatible(current, m)) : green[0];
  if (!compatible) {
    return {
      status: 'incomparable',
      currentRunId: input.currentRunId,
      reason: 'Earlier green runs exist, but none share the current environment/target/runner configuration.',
    };
  }
  return {
    status: 'found',
    currentRunId: input.currentRunId,
    baselineRunId: compatible.runId,
    baselineRun: summarizeBaseline(compatible),
  };
}

/** List recent persisted runs with status/environment/baseline metadata. */
export async function listRunHistory(
  storage: IResultStorageService,
  input: { suiteId: string; limit?: number; offset?: number },
): Promise<{ total: number; offset: number; limit: number; lastGreenRunId?: string; runs: RunHistoryEntry[]; flakyRequests: FlakyRequestEvidence[] }> {
  const manifests = (await storage.listRuns(input.suiteId)).sort(byStartDesc);
  const offset = Math.max(0, Math.floor(input.offset ?? 0));
  const limit = Math.min(100, Math.max(1, Math.floor(input.limit ?? 20)));
  const lastGreen = manifests.find((m) => m.status === 'completed' && (m.stats?.failed ?? 1) === 0);
  const runs = manifests.slice(offset, offset + limit).map((m) => ({
    runId: m.runId,
    status: m.status,
    environment: m.environment,
    startTime: m.startTime,
    targetType: m.targetType,
    targetName: m.targetName,
    iterations: m.config?.iterations ?? 1,
    totalRequests: m.stats?.totalRequests ?? 0,
    passed: m.stats?.passed ?? 0,
    failed: m.stats?.failed ?? 0,
    baselineEligible: m.status === 'completed' && (m.stats?.failed ?? 1) === 0,
  }));
  return { total: manifests.length, offset, limit, ...(lastGreen ? { lastGreenRunId: lastGreen.runId } : {}), runs, flakyRequests: classifyFlakyRequests(manifests) };
}

/**
 * Classify requests whose outcomes alternate across at least three comparable
 * runs. Configuration/environment changes split the comparable groups.
 */
export function classifyFlakyRequests(manifests: RunManifest[]): FlakyRequestEvidence[] {
  if (manifests.length < 3) return [];
  const ascending = [...manifests].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime));
  const groups = new Map<string, RunManifest[]>();
  for (const manifest of ascending) {
    const key = runFingerprint(manifest);
    groups.set(key, [...(groups.get(key) ?? []), manifest]);
  }

  const flaky: FlakyRequestEvidence[] = [];
  for (const runs of groups.values()) {
    if (runs.length < 3) continue;
    const names = new Set<string>();
    for (const run of runs) {
      for (const name of Object.keys(run.requestStats ?? {})) names.add(name);
    }
    for (const name of names) {
      const outcomes: Array<'passed' | 'failed' | 'unknown'> = runs.map((run) => {
        const stats = run.requestStats?.[name];
        if (!stats) return 'unknown';
        if (stats.failed > 0) return 'failed';
        if (stats.passed > 0) return 'passed';
        return 'unknown';
      });
      const known = outcomes.filter((o) => o !== 'unknown');
      if (known.length < 3) continue;
      if (!known.includes('passed') || !known.includes('failed')) continue;
      let transitions = 0;
      for (let i = 1; i < known.length; i++) {
        if (known[i] !== known[i - 1]) transitions++;
      }
      if (transitions < 2) continue;
      flaky.push({
        requestName: name,
        runIds: runs.map((run) => run.runId),
        outcomes,
        transitions,
        comparableRuns: known.length,
        reason: `Outcome alternated ${transitions} times across ${known.length} comparable runs.`,
      });
    }
  }
  return flaky.sort((a, b) => a.requestName.localeCompare(b.requestName));
}
