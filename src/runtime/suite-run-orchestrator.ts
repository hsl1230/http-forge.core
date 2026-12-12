/**
 * Suite run orchestrator — extracted from `SuiteExecutor` (debt #2).
 *
 * Owns the per-run control flow that was previously inlined in
 * `SuiteExecutor.execute`: abort wiring, per-iteration data-row seeding,
 * concurrency batching, `pm.setNextRequest` jump handling, JUnit report
 * generation, result finalization, and observer finish notification.
 *
 * `SuiteExecutor` still owns argument parsing, collaborator construction,
 * and final output assembly (via `buildSuiteRunOutput`); this class only
 * runs the graph and reports the run-level outcome.
 */

import type { ServiceContainer } from '../di/service-container';
import { InMemoryCookieJar } from '../infrastructure/cookie/in-memory-cookie-jar';
import type { ICookieJar } from '../infrastructure/script/interfaces';
import type { ISuiteRunObserver } from './suite-run-observer';
import type { NodeExecutionOutcome } from './suite-flow-runner';
import type { SuiteRunScope } from '../infrastructure/test-suite/composite-plan';
import { JUnitReportGenerator } from '../infrastructure/test-suite/junit-report-generator';
import { shouldGenerateReports } from './execution-helpers';

export interface SuiteRunOrchestratorDeps {
  container: ServiceContainer;
  suite: any;
  source: 'suite' | 'collection';
  env: string;
  iterations: number;
  concurrency: number;
  delayMs: number;
  stopOnError: boolean;
  filter: string[] | undefined;
  include: string[];
  reporters: string[];
  variables: Record<string, string>;
  observer: ISuiteRunObserver | undefined;
  abortSignal: AbortSignal | undefined;
  onConsoleOutput: ((msgs: string[], meta?: any) => void) | undefined;
  dataRows: Record<string, unknown>[];
  maxNodeLoopIterations: number;
  suiteDir: string | undefined;
  requestResolver: any;
  runScopes: SuiteRunScope;
  eligibleRequestCount: number;
  estimatedTotalRequests: number;
  flowState: any;
  iterationRows: Map<number, Record<string, unknown>>;
  scriptRunner: any;
  requestRunner: any;
  flowRunner: any;
  resultStorage: any;
  cookieJar: ICookieJar;
  abortCtrl: AbortController;
  runCounters: {
    passed: number;
    warned: number;
    failed: number;
    skipped: number;
    perRequestResults: object[];
    failedResults: object[];
    noAssertionNames: Set<string>;
  };
  runId: string;
  safeNodeName: (node: any) => string;
  evaluateNodeCondition: (expr: unknown, node: any, iter: number) => boolean;
  createExpressionContext: (node: any, iter: number) => any;
}

export interface SuiteRunOutcome {
  status: 'completed' | 'aborted' | 'error';
  runError?: string;
  reportPath: string | null;
  junitPath: string | null;
  durationMs: any;
}

export class SuiteRunOrchestrator {
  constructor(private readonly deps: SuiteRunOrchestratorDeps) {}

  async run(): Promise<SuiteRunOutcome> {
    const d = this.deps;
    const externalAbort = d.abortSignal;
    const onExternalAbort = () => d.abortCtrl.abort();
    if (externalAbort) {
      if (externalAbort.aborted) {
        d.abortCtrl.abort();
      } else {
        externalAbort.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    let status: 'completed' | 'aborted' | 'error' = 'completed';
    let runError: string | undefined;
    let reportPath: string | null = null;

    const toDurationStats = (): any => {
      const stats = d.resultStorage.getCurrentStats()?.stats;
      if (!stats) return null;
      return {
        min: stats.minDuration,
        max: stats.maxDuration,
        avg: stats.avgDuration,
        p50: stats.p50 ?? null,
        p95: stats.p95 ?? null,
        p99: stats.p99 ?? null,
      };
    };

    try {
      await this.runScope(d.runScopes, { jumped: false });
      status = d.abortCtrl.signal.aborted ? 'aborted' : 'completed';
    } catch (err) {
      status = 'error';
      runError = err instanceof Error ? err.message : String(err);
      throw err;
    } finally {
      externalAbort?.removeEventListener('abort', onExternalAbort);
      reportPath = await d.resultStorage.finalizeRun(status, shouldGenerateReports(d.include, d.reporters));
      const durationStats = toDurationStats();
      d.observer?.onRunFinish?.({
        runId: d.runId,
        suiteId: d.suite.id,
        status,
        summary: {
          total: d.runCounters.passed + d.runCounters.warned + d.runCounters.failed,
          passed: d.runCounters.passed,
          failed: d.runCounters.failed,
          warned: d.runCounters.warned,
          skipped: d.runCounters.skipped,
          allPassed: d.runCounters.failed === 0,
          ...(durationStats ? { durationMs: durationStats } : {}),
        },
        reportPath,
        ...(runError ? { error: runError } : {}),
      });
    }

    let junitPath: string | null = null;
    if (d.reporters.includes('junit')) {
      try {
        junitPath = await new JUnitReportGenerator(d.resultStorage.getBasePath()).generate(d.suite.id, d.runId);
      } catch (e) {
        console.warn('[direct-execution] JUnit report generation failed:', e);
      }
    }

    const durationMs = toDurationStats();
    return { status, runError, reportPath, junitPath, durationMs };
  }

  /**
   * Run one folder scope: setup hooks once, child folders, this folder's suites
   * for every iteration, then teardown hooks once. Teardown runs even when the
   * suites (or a child scope) fail (spec §3.4 / §4.2).
   */
  private async runScope(scope: SuiteRunScope, state: { jumped: boolean }): Promise<void> {
    const d = this.deps;
    await d.flowRunner.executeNodes(1, scope.setup);
    try {
      for (const child of scope.children) {
        if (state.jumped || d.abortCtrl.signal.aborted) break;
        await this.runScope(child, state);
      }
      if (state.jumped) return;
      for (let batchStart = 1; batchStart <= d.iterations; batchStart += d.concurrency) {
        if (d.abortCtrl.signal.aborted) break;
        const batchEnd = Math.min(batchStart + d.concurrency - 1, d.iterations);
        const batch = Array.from({ length: batchEnd - batchStart + 1 }, (_, i) => batchStart + i);
        const outcomes = await Promise.all(batch.map((iter) => this.runIteration(iter, scope.nodes)));
        const jumped = outcomes.find((o) => o.jumpTo !== undefined);
        if (jumped) {
          if (typeof jumped.jumpTo === 'string') {
            d.observer?.onLog?.('warn', `pm.setNextRequest target "${jumped.jumpTo}" was not found; stopping run`);
          }
          state.jumped = true;
          break;
        }
      }
    } finally {
      await d.flowRunner.executeNodes(1, scope.teardown);
    }
  }

  private async runIteration(iter: number, nodes: any[]): Promise<NodeExecutionOutcome> {
    const d = this.deps;
    const row = d.dataRows.length > 0
      ? d.dataRows[(iter - 1) % d.dataRows.length]
      : {};
    d.iterationRows.set(iter, { ...row });
    if (Object.keys(row).length > 0) {
      d.flowState.vars = { ...d.flowState.vars, ...row };
    }
    return d.flowRunner.executeNodes(iter, nodes);
  }
}
