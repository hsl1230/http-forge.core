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
import { buildSuiteRunScopesForSuite, flattenRunScopes } from '../infrastructure/test-suite/composite-plan';
import { loadSuiteFromFile } from '../infrastructure/test-suite/hook-discovery';
import { materializeExternalContent } from '../infrastructure/test-suite/external-content';
import { assertValidSuitePlan, resolveSuiteRef } from '../infrastructure/test-suite/suite-ref';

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

    const suitesRoot = container.config?.getSuitesPath?.() ?? '';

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

    // Folder-hooks spec §3.1: the runner owns hook bracketing. Hooks never
    // appear in a composite plan; they are executed once around the scopes.
    const runScopes = buildSuiteRunScopesForSuite(suite, rootNodes, source === 'suite' ? suitesRoot : undefined);

    // Folder-hooks spec §5.2: resolve/validate external suite references before
    // any execution so missing refs, hook targets and cycles fail fast.
    assertValidSuitePlan(flattenRunScopes(runScopes), suitesRoot);

    const loadReferencedSuiteNodes = (node: any): any[] | undefined => {
      const ref = String(node?.suiteRef ?? '').trim();
      const resolved = resolveSuiteRef(suitesRoot, ref);
      if (!resolved) return undefined;
      const data = loadSuiteFromFile(resolved.filePath);
      return materializeExternalContent(
        Array.isArray(data?.nodes) ? data.nodes : [],
        resolved.dir,
        data?.scripts
      );
    };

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
    const suiteErrors: Array<{ suite: string; error: string }> = [];
    let totalPassed = 0;
    let totalFailed = 0;
    let totalWarned = 0;
    let totalSkipped = 0;
    // Set so duplicate names across iterations are counted only once
    const noAssertionNames = new Set<string>();

    estimatedTotalRequests = estimateEnabledRequestNodes(rootNodes, loadReferencedSuiteNodes) * iterations;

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
      suitesDir: container.config?.getSuitesPath?.() ?? '',
      maxNodeLoopIterations,
      state: flowState,
      scriptRunner,
      requestRunner,
      createExpressionContext,
      evaluateCondition: evaluateNodeCondition,
      safeNodeName,
      onBlockError: ({ blockName, error }) => {
        suiteErrors.push({ suite: blockName, error: error.message });
        totalFailed += 1;
        failedResults.push({ type: 'suite-error', suite: blockName, error: error.message });
        observer?.onLog?.('error', `Suite "${blockName}" failed: ${error.message}`);
        return !stopOnError;
      },
    });

    observer?.onRunStart?.({
      runId,
      suiteId: suite.id,
      suiteName: suite.name,
      environment: env,
      totalRequests: estimatedTotalRequests,
      iterations
    });

    const { SuiteRunOrchestrator } = await import('./suite-run-orchestrator');

    const orchestrator = new SuiteRunOrchestrator({
      container,
      suite,
      source,
      env,
      iterations,
      concurrency,
      delayMs,
      stopOnError,
      filter,
      include,
      reporters,
      variables,
      observer,
      abortSignal,
      onConsoleOutput,
      dataRows,
      maxNodeLoopIterations,
      suiteDir,
      requestResolver,
      runScopes,
      eligibleRequestCount,
      estimatedTotalRequests,
      flowState,
      iterationRows,
      scriptRunner,
      requestRunner,
      flowRunner,
      resultStorage,
      cookieJar,
      abortCtrl,
      runCounters,
      runId,
      safeNodeName,
      evaluateNodeCondition,
      createExpressionContext,
    });

    const outcome = await orchestrator.run();

    const summaryKey = source === 'collection' ? 'collection' : 'suite';

    return buildSuiteRunOutput({
      suiteName: suite.name,
      summaryKey,
      environment: env,
      passed: runCounters.passed,
      failed: runCounters.failed,
      warned: runCounters.warned,
      iterations,
      concurrency,
      include,
      failedResults: runCounters.failedResults as object[],
      perRequestResults: runCounters.perRequestResults as object[],
      reportPath: outcome.reportPath,
      junitPath: outcome.junitPath,
      durationMs: outcome.durationMs,
      eligibleRequestCount,
      noAssertionNames: runCounters.noAssertionNames,
      suiteErrors,
    });
  }
}