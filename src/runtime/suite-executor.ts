/**
 * Suite flow engine for direct execution.
 *
 * Encapsulates the node-graph interpreter used to execute a test suite
 * (or a collection replayed as a suite): conditional/loop/switch nodes,
 * request execution, pre/post scripts, per-iteration concurrency, result
 * persistence, and report generation.
 */

import type { ServiceContainer } from '../di/service-container';
import { InMemoryCookieJar } from '../infrastructure/cookie/in-memory-cookie-jar';
import type { ConsoleOutputCallback } from '../infrastructure/execution/collection-request-executor-interfaces';
import type { ICookieJar } from '../infrastructure/script/interfaces';
import type { SuiteRequest } from '../infrastructure/test-suite/interfaces';
import { JUnitReportGenerator } from '../infrastructure/test-suite/junit-report-generator';
import { ResultStorageService } from '../infrastructure/test-suite/result-storage-service';
import type { CollectionRequest, RequestAuth, RequestScripts } from '../types/types';
import { evaluateExpression } from '../utils/expression-evaluator';
import type { ISuiteRunObserver, SuiteRunDurationStats } from './suite-run-observer';
import * as fs from 'fs';
import * as path from 'path';
import {
  getDirectMaxRequestsLimit,
  shouldEnforceMaxRequests,
  shouldGenerateReports,
  toStringRecord,
} from './execution-helpers';
import { warnOnCollectionVersionDrift } from './suite-drift-guard';
import { SuiteRunState } from './suite-run-state';
import { SuiteScriptRunner } from './suite-script-runner';
import { SuiteRequestRunner } from './suite-request-runner';
import { SuiteFlowRunner } from './suite-flow-runner';
import type { NodeExecutionOutcome } from './suite-flow-runner';
import { createSuiteExpressionContext } from './suite-expression-context';
import { buildSuiteRunOutput } from './suite-run-output';
import { countEligibleRequests, estimateEnabledRequestNodes } from './suite-node-utils';

/** A suite request resolved through a host-provided store (embedded copy, scripts, auth chains). */
export interface ResolvedSuiteRequest {
  request: CollectionRequest;
  collectionScripts?: RequestScripts;
  collectionAuth?: RequestAuth;
  folderScriptsChain: RequestScripts[];
  folderAuthChain: RequestAuth[];
  resolvedFolderPath?: string;
  resolvedCollectionName?: string;
}

/**
 * Host port used to resolve a suite request reference. VS Code passes its
 * `TestSuiteStore`; core callers can omit it to use collection lookup.
 */
export interface ISuiteRequestResolver {
  resolveRequestEntry(suiteRequest: SuiteRequest): ResolvedSuiteRequest | undefined;
}

/**
 * Executes a suite node graph against a resolved service container.
 *
 * The whole flow engine lives here so the public entry points in
 * `direct-execution.ts` stay thin. One instance is scoped to one run.
 */
export class SuiteExecutor {
  constructor(
    private readonly container: ServiceContainer,
    private readonly suiteDir?: string,
    private readonly requestResolver?: ISuiteRequestResolver,
  ) {}

  async execute(
    suite: any,
    args: Record<string, unknown>,
    source: 'suite' | 'collection'
  ): Promise<unknown> {
    const container = this.container;
    const suiteDir = this.suiteDir;
    const requestResolver = this.requestResolver;
    const env = (args.environment as string | undefined) ?? container.environmentConfig.getSelectedEnvironment();
    const iterations: number = (args.iterations as number | undefined) ?? suite.config?.iterations ?? 1;
    const stopOnError: boolean = (args.stopOnError as boolean | undefined) ?? suite.config?.stopOnError ?? false;
    const delayMs: number = (args.delay as number | undefined) ?? suite.config?.delayBetweenRequests ?? 0;
    const concurrency: number = Math.max(1, Math.min(50, (args.concurrency as number | undefined) ?? 1));
    const filter = args.requestFilter as string[] | undefined;
    const include = (args.include as string[] | undefined) ?? [];
    const reporters = (args.reporters as string[] | undefined) ?? [];
    const wantJUnit = reporters.includes('junit');
    const variables = toStringRecord(args.variables as Record<string, unknown> | undefined);
    const enforceMaxRequests = shouldEnforceMaxRequests();
    const generateReports = shouldGenerateReports(include, reporters);
    const observer = args.observer as ISuiteRunObserver | undefined;
    const abortSignal = args.abortSignal as AbortSignal | undefined;
    const onConsoleOutput = args.onConsoleOutput as ConsoleOutputCallback | undefined;
    const dataRows = (Array.isArray(args.dataRows) ? args.dataRows : []) as Record<string, unknown>[];

    const maxNodeLoopIterations = Math.max(1, Math.min(10_000, Number(args.maxNodeLoopIterations ?? 100)));

    if (dataRows.length > 0 && concurrency > 1) {
      throw new Error('Data-driven suite runs require concurrency 1');
    }

    const flowState = new SuiteRunState(variables);

    // Raw data-file row per iteration (Postman-compatible `pm.iterationData`).
    const iterationRows = new Map<number, Record<string, unknown>>();

    const scriptRunner = new SuiteScriptRunner({
      container,
      suite,
      suiteDir,
      env,
      iterations,
      state: flowState,
      getIterationRow: (i: number) => iterationRows.get(i) ?? {},
    });

    warnOnCollectionVersionDrift(suite, container.collection as any);

    // Progress denominator; assigned once the root graph is known.
    let estimatedTotalRequests = 0;

    function safeNodeName(node: any): string {
      return node?.name || node?.label || node?.id || 'flow-node';
    }

    function evaluateNodeCondition(expression: unknown, node: any, iter: number): boolean {
      if (typeof expression !== 'string' || !expression.trim()) {
        return true;
      }

      const value = evaluateExpression(expression, createExpressionContext(node, iter));
      return Boolean(value);
    }

    const rootNodes: any[] = Array.isArray(suite.nodes)
      ? suite.nodes
      : Array.isArray(suite.requests)
        ? suite.requests.map((request: any) => ({ type: 'request', request }))
        : [];

    const eligibleRequestCount = countEligibleRequests(rootNodes, filter);

    if (enforceMaxRequests) {
      const maxRequests = getDirectMaxRequestsLimit();
      const totalCalls = eligibleRequestCount * iterations;
      if (totalCalls > maxRequests) {
        throw new Error(
          `Suite "${suite.name}" would execute ${totalCalls} request calls (${eligibleRequestCount} requests × ` +
          `${iterations} iterations), which exceeds HTTP_FORGE_MAX_REQUESTS (${maxRequests}). ` +
          `Reduce iterations, use requestFilter, or increase HTTP_FORGE_MAX_REQUESTS.`
        );
      }
    }

    // Results are always persisted to disk so they are available for the VS Code
    // history view and on-demand report generation. The `--include report` flag
    // (or HTTP_FORGE_GENERATE_REPORTS) only controls HTML report generation.
    const resultStorage = new ResultStorageService(container.config);
    const runId = await resultStorage.initializeRun(
      suite.id,
      suite.name,
      env,
      { iterations, delayBetweenRequests: delayMs, stopOnError },
      {
        targetType: source === 'suite' ? 'suite' : 'collection',
        targetName: suite.name,
        collectionName: source === 'suite' ? undefined : (suite as any).collectionName,
        folderPath: source === 'suite' ? undefined : (suite as any).folderPath,
      }
    );

    const perRequestResults: object[] = [];
    const failedResults: object[] = [];
    let totalPassed = 0;
    let totalFailed = 0;
    let totalWarned = 0;
    let totalSkipped = 0;
    // Set so duplicate names across iterations are counted only once
    const noAssertionNames = new Set<string>();

    estimatedTotalRequests = estimateEnabledRequestNodes(rootNodes) * iterations;

    const abortCtrl = new AbortController();
    const externalAbort = abortSignal;
    const onExternalAbort = () => abortCtrl.abort();
    if (externalAbort) {
      if (externalAbort.aborted) {
        abortCtrl.abort();
      } else {
        externalAbort.addEventListener('abort', onExternalAbort, { once: true });
      }
    }
    const cookieJar = (args.cookieJar as ICookieJar | undefined) ?? new InMemoryCookieJar();

    const runCounters = {
      get passed() { return totalPassed; },
      set passed(v: number) { totalPassed = v; },
      get warned() { return totalWarned; },
      set warned(v: number) { totalWarned = v; },
      get failed() { return totalFailed; },
      set failed(v: number) { totalFailed = v; },
      get skipped() { return totalSkipped; },
      set skipped(v: number) { totalSkipped = v; },
      perRequestResults,
      failedResults,
      noAssertionNames,
    };

    const requestRunner = new SuiteRequestRunner({
      container,
      env,
      iterations,
      cookieJar,
      state: flowState,
      requestResolver,
      args,
      filter,
      include,
      delayMs,
      stopOnError,
      abortCtrl,
      getIterationRow: (i: number) => iterationRows.get(i) ?? {},
      resultStorage,
      observer,
      getEstimatedTotalRequests: () => estimatedTotalRequests,
      counters: runCounters,
      onConsoleOutput,
    });

    const createExpressionContext = createSuiteExpressionContext({
      container,
      env,
      state: flowState,
      getIterationRow: (i: number) => iterationRows.get(i) ?? {},
    });

    const flowRunner = new SuiteFlowRunner({
      abortSignal: abortCtrl.signal,
      suiteDir,
      maxNodeLoopIterations,
      state: flowState,
      scriptRunner,
      requestRunner,
      createExpressionContext,
      evaluateCondition: evaluateNodeCondition,
      safeNodeName,
    });

    observer?.onRunStart?.({
      runId,
      suiteId: suite.id,
      suiteName: suite.name,
      environment: env,
      totalRequests: estimatedTotalRequests,
      iterations
    });

    /**
     * Run one full iteration of the suite sequentially.
     * Each virtual user runs the complete request flow in order so that
     * inter-request dependencies (e.g. login → token → protected call) are
     * preserved. Concurrency means N independent VUs running in parallel, NOT
     * requests within a single flow running in parallel.
     */
    async function runIteration(iter: number): Promise<NodeExecutionOutcome> {
      const row = dataRows.length > 0
        ? dataRows[(iter - 1) % dataRows.length]
        : {};
      iterationRows.set(iter, { ...row });
      if (Object.keys(row).length > 0) {
        flowState.vars = { ...flowState.vars, ...row };
      }
      return flowRunner.executeNodes(iter, rootNodes);
    }

    const toDurationStats = (): SuiteRunDurationStats | null => {
      const stats = resultStorage.getCurrentStats()?.stats;
      if (!stats) {
        return null;
      }
      return {
        min: stats.minDuration,
        max: stats.maxDuration,
        avg: stats.avgDuration,
        p50: stats.p50 ?? null,
        p95: stats.p95 ?? null,
        p99: stats.p99 ?? null,
      };
    };

    let status: 'completed' | 'aborted' | 'error' = 'completed';
    let runError: string | undefined;
    let reportPath: string | null = null;

    try {
      // Run iterations in concurrent batches of size `concurrency`.
      // Each iteration is a complete sequential run of the full request flow,
      // so inter-request dependencies (login → token → protected call) are
      // always respected within an iteration.
      for (let batchStart = 1; batchStart <= iterations; batchStart += concurrency) {
        if (abortCtrl.signal.aborted) break;
        const batchEnd = Math.min(batchStart + concurrency - 1, iterations);
        const batch = Array.from({ length: batchEnd - batchStart + 1 }, (_, i) => batchStart + i);
        const outcomes = await Promise.all(batch.map(runIteration));
        const jumped = outcomes.find(outcome => outcome.jumpTo !== undefined);
        if (jumped) {
          if (typeof jumped.jumpTo === 'string') {
            observer?.onLog?.('warn', `pm.setNextRequest target "${jumped.jumpTo}" was not found; stopping run`);
          }
          break;
        }
      }
      status = abortCtrl.signal.aborted ? 'aborted' : 'completed';
    } catch (err) {
      status = 'error';
      runError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      externalAbort?.removeEventListener('abort', onExternalAbort);
      reportPath = await resultStorage.finalizeRun(status, generateReports);
      const durationStats = toDurationStats();
      observer?.onRunFinish?.({
        runId,
        suiteId: suite.id,
        status,
        summary: {
          total: totalPassed + totalWarned + totalFailed,
          passed: totalPassed,
          failed: totalFailed,
          warned: totalWarned,
          skipped: totalSkipped,
          allPassed: totalFailed === 0,
          ...(durationStats ? { durationMs: durationStats } : {})
        },
        reportPath,
        ...(runError ? { error: runError } : {})
      });
    }

    let junitPath: string | null = null;
    if (wantJUnit) {
      try {
        junitPath = await new JUnitReportGenerator(resultStorage.getBasePath()).generate(suite.id, runId);
      } catch (e) {
        console.warn('[direct-execution] JUnit report generation failed:', e);
      }
    }

    const summaryKey = source === 'collection' ? 'collection' : 'suite';
    const durationMs = toDurationStats();

    return buildSuiteRunOutput({
      suiteName: suite.name,
      summaryKey,
      environment: env,
      passed: totalPassed,
      failed: totalFailed,
      warned: totalWarned,
      iterations,
      concurrency,
      include,
      failedResults,
      perRequestResults,
      reportPath,
      junitPath,
      durationMs,
      eligibleRequestCount,
      noAssertionNames,
    });
  }
}