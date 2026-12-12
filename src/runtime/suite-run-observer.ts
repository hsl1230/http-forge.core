/**
 * Suite run observer contract.
 *
 * `SuiteExecutor` is headless by default (CLI/MCP). Hosts that need live UI
 * (VS Code, embedded apps) inject an observer to receive run lifecycle and
 * per-request events without reimplementing the flow engine.
 */

import type { ResultSummary } from '../infrastructure/test-suite/result-storage';
import type { ExecutionResult } from '../types/types';

export interface SuiteRunDurationStats {
  min: number;
  max: number;
  avg: number;
  p50: number | null;
  p95: number | null;
  p99: number | null;
}

export interface SuiteRunStartInfo {
  runId: string;
  suiteId: string;
  suiteName: string;
  environment: string;
  totalRequests: number;
  iterations: number;
}

export interface SuiteRequestResultInfo {
  /** Full execution result (assertions, response, variables). */
  result: ExecutionResult;
  /** Compact summary that was persisted to the run index. */
  summary: ResultSummary;
  iteration: number;
  completedCount: number;
  totalRequests: number;
  collectionId: string;
  collectionName: string;
  groupPath?: string;
  groupType?: 'folder' | 'block';
}

export interface SuiteRunProgress {
  current: number;
  total: number;
  passed: number;
  failed: number;
  warned: number;
  skipped: number;
}

export interface SuiteRunFinishInfo {
  runId: string;
  suiteId: string;
  status: 'completed' | 'aborted' | 'error';
  summary: {
    total: number;
    passed: number;
    failed: number;
    warned: number;
    skipped: number;
    allPassed: boolean;
    durationMs?: SuiteRunDurationStats;
  };
  reportPath: string | null;
  error?: string;
}

export interface ISuiteRunObserver {
  onRunStart?(info: SuiteRunStartInfo): void;
  onRequestResult?(info: SuiteRequestResultInfo): void;
  onProgress?(progress: SuiteRunProgress): void;
  onRunFinish?(info: SuiteRunFinishInfo): void;
  onLog?(level: 'info' | 'warn' | 'error', message: string): void;
}
