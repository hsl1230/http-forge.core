import { buildRunFailureEvidence } from './run-evidence';
import { buildResultFileName, type FullResultDetails, type IResultStorageService, type ResultSummary, type RunManifest } from '../test-suite/result-storage';
import { McpToolError } from '../../runtime/mcp-errors';

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 50;
const MAX_FAILURE_ASSERTIONS = 20;

export interface ComparePersistedRunsOptions {
  suiteId: string;
  baselineRunId: string;
  currentRunId: string;
  offset?: number;
  limit?: number;
}

interface IndexedResult extends ResultSummary {
  resultFile: string;
}

function resultKey(result: ResultSummary): string {
  return `${result.r}\u0000${result.it}`;
}

async function readSummaries(
  storage: IResultStorageService,
  suiteId: string,
  manifest: RunManifest,
): Promise<Map<string, IndexedResult>> {
  const results = new Map<string, IndexedResult>();
  for (let pageNumber = 1; pageNumber <= manifest.totalIndexPages; pageNumber += 1) {
    const page = await storage.getIndexPage(suiteId, manifest.runId, pageNumber);
    for (const summary of page.summaries) {
      results.set(resultKey(summary), {
        ...summary,
        resultFile: buildResultFileName(summary.i, summary.it, summary.r),
      });
    }
  }
  return results;
}

function comparisonEvidence(runId: string, result: FullResultDetails) {
  const evidence = buildRunFailureEvidence({
    requestId: result.requestId,
    name: result.name,
    iteration: result.iteration,
    method: result.method,
    url: result.url,
    requestHeaders: result.request?.headers,
    requestBody: result.request?.body?.content,
    status: result.status,
    duration: result.duration,
    headers: result.response?.headers,
    body: result.response?.body,
    failedTests: (result.assertions ?? []).filter((assertion) => !assertion.passed).map(({ name }) => ({ name })),
  });
  return { ...evidence, evidenceId: `${runId}:${evidence.evidenceId}` };
}

async function safeDetails(
  storage: IResultStorageService,
  suiteId: string,
  runId: string,
  result: IndexedResult | undefined,
): Promise<FullResultDetails | undefined> {
  if (!result) return undefined;
  try {
    return await storage.getResultDetails(suiteId, runId, result.resultFile);
  } catch {
    return undefined;
  }
}

function failedAssertionNames(details: FullResultDetails | undefined): string[] | undefined {
  if (!details) return undefined;
  return (details.assertions ?? [])
    .filter((assertion) => !assertion.passed)
    .map(({ name }) => name.slice(0, 160))
    .slice(0, MAX_FAILURE_ASSERTIONS);
}

function bodyShape(evidence: ReturnType<typeof comparisonEvidence> | undefined) {
  return evidence?.response.body?.fields ?? [];
}

/** Compare two completed persisted runs without exposing response values. */
export async function comparePersistedRuns(
  storage: IResultStorageService,
  options: ComparePersistedRunsOptions,
) {
  if (options.baselineRunId === options.currentRunId) {
    throw new McpToolError('VALIDATION', 'Choose two different run IDs to compare.');
  }
  let baseline: RunManifest;
  let current: RunManifest;
  try {
    [baseline, current] = await Promise.all([
      storage.getManifest(options.suiteId, options.baselineRunId),
      storage.getManifest(options.suiteId, options.currentRunId),
    ]);
  } catch {
    throw new McpToolError('NOT_FOUND', 'One or both persisted runs were not found for this suite.');
  }
  if (baseline.status !== 'completed' || current.status !== 'completed') {
    throw new McpToolError('VALIDATION', 'Only completed persisted runs can be compared.');
  }
  if (baseline.targetType !== current.targetType || baseline.targetName !== current.targetName) {
    throw new McpToolError('VALIDATION', 'The runs have different target scopes and are not comparable.');
  }

  const [baselineResults, currentResults] = await Promise.all([
    readSummaries(storage, options.suiteId, baseline),
    readSummaries(storage, options.suiteId, current),
  ]);
  const keys = [...new Set([...baselineResults.keys(), ...currentResults.keys()])].sort();
  const candidates = [] as Array<{
    before?: IndexedResult;
    after?: IndexedResult;
    kind: 'removed' | 'added' | 'newly_failing' | 'fixed' | 'still_failing' | 'changed';
    latencyRegression: boolean;
    beforeDetails?: FullResultDetails;
    afterDetails?: FullResultDetails;
    beforeEvidence?: ReturnType<typeof comparisonEvidence>;
    afterEvidence?: ReturnType<typeof comparisonEvidence>;
    responseShapeChanged: boolean;
  }>;
  for (const key of keys) {
    const before = baselineResults.get(key);
    const after = currentResults.get(key);
    const [beforeDetails, afterDetails] = await Promise.all([
      safeDetails(storage, options.suiteId, baseline.runId, before),
      safeDetails(storage, options.suiteId, current.runId, after),
    ]);
    const beforeEvidence = beforeDetails ? comparisonEvidence(baseline.runId, beforeDetails) : undefined;
    const afterEvidence = afterDetails ? comparisonEvidence(current.runId, afterDetails) : undefined;
    const responseShapeChanged = JSON.stringify(bodyShape(beforeEvidence)) !== JSON.stringify(bodyShape(afterEvidence));
    const beforeAssertions = failedAssertionNames(beforeDetails) ?? [];
    const afterAssertions = failedAssertionNames(afterDetails) ?? [];
    const assertionNamesChanged = JSON.stringify(beforeAssertions) !== JSON.stringify(afterAssertions);
    if (!before || !after) {
      candidates.push({
        before, after, kind: before ? 'removed' : 'added', latencyRegression: false,
        beforeDetails, afterDetails, beforeEvidence, afterEvidence, responseShapeChanged,
      });
      continue;
    }
    const durationDeltaMs = after.d - before.d;
    const latencyRegression = durationDeltaMs >= Math.max(100, before.d * 0.2);
    if (before.p === after.p && before.s === after.s && before.af === after.af
      && !latencyRegression && !responseShapeChanged && !assertionNamesChanged) continue;
    const kind = before.p && !after.p
      ? 'newly_failing' as const
      : !before.p && after.p
        ? 'fixed' as const
        : !before.p && !after.p
          ? 'still_failing' as const
          : 'changed' as const;
    candidates.push({
      before, after, kind, latencyRegression,
      beforeDetails, afterDetails, beforeEvidence, afterEvidence, responseShapeChanged,
    });
  }

  const offset = Number.isFinite(options.offset) ? Math.max(0, Math.floor(options.offset!)) : 0;
  const limit = Number.isFinite(options.limit)
    ? Math.min(MAX_LIMIT, Math.max(1, Math.floor(options.limit!)))
    : DEFAULT_LIMIT;
  const page = candidates.slice(offset, offset + limit);
  const requestDiffs = page.map((candidate) => {
    const beforeDetails = candidate.beforeDetails;
    const afterDetails = candidate.afterDetails;
    const beforeEvidence = candidate.beforeEvidence;
    const afterEvidence = candidate.afterEvidence;
    const durationDeltaMs = candidate.before && candidate.after ? candidate.after.d - candidate.before.d : undefined;
    return {
      kind: candidate.kind,
      requestId: candidate.after?.r ?? candidate.before?.r,
      requestName: candidate.after?.n ?? candidate.before?.n,
      iteration: candidate.after?.it ?? candidate.before?.it,
      baseline: candidate.before ? { passed: candidate.before.p, status: candidate.before.s, durationMs: candidate.before.d } : undefined,
      current: candidate.after ? { passed: candidate.after.p, status: candidate.after.s, durationMs: candidate.after.d } : undefined,
      ...(candidate.before && candidate.after && candidate.before.s !== candidate.after.s
        ? { statusChanged: { from: candidate.before.s, to: candidate.after.s } }
        : {}),
      ...(candidate.before && candidate.after && candidate.before.af !== candidate.after.af
        ? { failedAssertionCountDelta: candidate.after.af - candidate.before.af }
        : {}),
      ...(durationDeltaMs !== undefined ? { durationDeltaMs, latencyRegression: candidate.latencyRegression } : {}),
      ...(beforeDetails || afterDetails ? {
        assertionChanges: {
          baselineFailed: failedAssertionNames(beforeDetails) ?? [],
          currentFailed: failedAssertionNames(afterDetails) ?? [],
        },
      } : {}),
      ...(beforeEvidence || afterEvidence ? {
        evidence: { ...(beforeEvidence ? { baseline: beforeEvidence } : {}), ...(afterEvidence ? { current: afterEvidence } : {}) },
      } : {}),
      responseShapeChanged: candidate.responseShapeChanged,
    };
  });

  const newlyFailing = candidates.filter(({ kind }) => kind === 'newly_failing').length;
  const fixed = candidates.filter(({ kind }) => kind === 'fixed').length;
  const stillFailing = candidates.filter(({ kind }) => kind === 'still_failing').length;
  const added = candidates.filter(({ kind }) => kind === 'added').length;
  const removed = candidates.filter(({ kind }) => kind === 'removed').length;
  const truncated = offset + page.length < candidates.length;
  return {
    baseline: { runId: baseline.runId, startTime: baseline.startTime, environment: baseline.environment, stats: baseline.stats },
    current: { runId: current.runId, startTime: current.startTime, environment: current.environment, stats: current.stats },
    summaryDelta: {
      totalRequests: current.stats.totalRequests - baseline.stats.totalRequests,
      passed: current.stats.passed - baseline.stats.passed,
      failed: current.stats.failed - baseline.stats.failed,
      totalDurationMs: current.stats.totalDuration - baseline.stats.totalDuration,
    },
    outcomes: { newlyFailing, fixed, stillFailing, added, removed, changed: candidates.length },
    requestDiffs,
    page: { offset, shown: requestDiffs.length, total: candidates.length, truncated },
    truncated,
    flakiness: {
      candidates: [],
      note: 'Two runs can show outcome changes but cannot establish flakiness; that requires comparable run history.',
    },
  };
}
