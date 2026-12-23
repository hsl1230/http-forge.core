/**
 * Executes a single suite request node and records its result.
 *
 * Single Responsibility: resolve the request, apply overrides, run it, and
 * update run counters/observers. Kept out of the flow executor.
 */

import type { ConsoleOutputCallback } from '../infrastructure/execution/collection-request-executor-interfaces';
import { redactBody, redactHeaders, redactSecretValuesDeep, redactUrl } from '../infrastructure/security/sensitive-data-redactor';
import { getSecretValues } from '../infrastructure/security/secret-values';
import { isWarnedResult } from '../infrastructure/test-suite/assertion-status';
import type { ResultStorageService } from '../infrastructure/test-suite/result-storage-service';
import type { CollectionRequest, ExecutionResult, RequestAuth, RequestScripts } from '../types/types';
import { resolveCollectionVariables } from '../infrastructure/collection/collection-variable-scope';
import { findRequestInCollection } from './collection-traversal';
import {
  applyOverrides,
  getRedactedCookies,
  getRedactedResponseHeaders,
  isSuccessfulExecutionStatus,
  resolveInheritedAuth,
  toExecutionRequest,
  toStringRecord,
  tryParseJson,
} from './execution-helpers';
import { resolveResultGrouping } from './result-grouping';
import { applyRequestOverrides } from './suite-node-context';
import type { SuiteRunState } from './suite-run-state';
import type { SuiteRequest } from '../infrastructure/test-suite/interfaces';
import type { ISuiteRunObserver } from './suite-run-observer';
import type { ServiceContainer } from '../di/service-container';
import type { ICookieJar } from '../infrastructure/script/interfaces';

export interface SuiteRunCounters {
  passed: number;
  warned: number;
  failed: number;
  skipped: number;
  perRequestResults: object[];
  failedResults: object[];
  noAssertionNames: Set<string>;
}

export interface SuiteRequestRunnerDeps {
  container: ServiceContainer;
  env: string;
  iterations: number;
  cookieJar: ICookieJar;
  state: SuiteRunState;
  requestResolver?: any;
  args: Record<string, unknown>;
  filter?: string[];
  include: string[];
  delayMs: number;
  stopOnError: boolean;
  abortCtrl: AbortController;
  getIterationRow: (iter: number) => Record<string, unknown>;
  resultStorage: ResultStorageService;
  observer?: ISuiteRunObserver;
  getEstimatedTotalRequests: () => number;
  counters: SuiteRunCounters;
  onConsoleOutput?: ConsoleOutputCallback;
}

export class SuiteRequestRunner {
  constructor(private readonly deps: SuiteRequestRunnerDeps) {}

  async execute(iter: number, req: SuiteRequest, blockLabel?: string): Promise<string | null | undefined> {
    const d = this.deps;
    const { container, state, abortCtrl } = d;

    if (abortCtrl.signal.aborted) return undefined;
    if (req.enabled === false) return undefined;
    if (d.filter && !d.filter.some(f => req.name.toLowerCase().includes(f.toLowerCase()))) return undefined;

    let request: CollectionRequest;
    let collectionScripts: RequestScripts | undefined;
    let folderScriptsChain: RequestScripts[] = [];
    let collectionAuth: RequestAuth | undefined;
    let folderAuthChain: RequestAuth[] = [];
    let collectionName: string;
    let folderPath: string;

    const collection = container.collection.getCollection(req.collectionId);
    const found = collection ? findRequestInCollection(collection, req.requestId) : undefined;

    if (req.embeddedRequest) {
      // Composite runs: use the suite's embedded request copy (including its
      // pre/post scripts) while keeping collection/folder auth and scripts live.
      request = req.embeddedRequest;
      const liveRequest = collection
        ? (container.collection.findRequest(collection.id, req.requestId) ?? found?.request)
        : undefined;
      // Suite snapshots may omit an externally stored body; fall back to the
      // live collection only when the embedded copy has none.
      if (request.body == null && liveRequest?.body != null) {
        request = { ...request, body: liveRequest.body };
      }
      collectionScripts = collection?.scripts;
      folderScriptsChain = found?.folderScriptsChain ?? [];
      collectionAuth = collection?.auth;
      folderAuthChain = found?.folderAuthChain ?? [];
      collectionName = collection?.name ?? req.collectionName ?? '';
      folderPath = found?.folderPath ?? req.folderPath ?? '';
    } else if (d.requestResolver) {
      const resolved = d.requestResolver.resolveRequestEntry(req);
      if (!resolved) return undefined;
      request = resolved.request;
      collectionScripts = resolved.collectionScripts;
      folderScriptsChain = resolved.folderScriptsChain ?? [];
      collectionAuth = resolved.collectionAuth;
      folderAuthChain = resolved.folderAuthChain ?? [];
      collectionName = resolved.resolvedCollectionName ?? req.collectionName ?? '';
      folderPath = resolved.resolvedFolderPath ?? req.folderPath ?? '';
    } else {
      if (!collection) return undefined;
      if (!found) return undefined;
      request = container.collection.findRequest(collection.id, req.requestId) ?? found.request;
      collectionScripts = collection.scripts;
      folderScriptsChain = found.folderScriptsChain;
      collectionAuth = collection.auth;
      folderAuthChain = found.folderAuthChain;
      collectionName = collection.name;
      folderPath = req.folderPath ?? '';
    }

    const effectiveAuth = resolveInheritedAuth(request.auth, folderAuthChain, collectionAuth);

    const executor = container.collectionRequestExecutorFactory.create({
      environment: d.env,
      collectionScripts,
      folderScriptsChain,
      collectionName,
      collectionAuth,
      onConsoleOutput: d.onConsoleOutput,
      cookieJar: d.cookieJar,
      iteration: iter,
      iterationCount: d.iterations,
      webSocketClient: container.webSocketClient,
      socketIoClient: container.socketIoClient,
    });
    executor.setIterationData({ ...(d.getIterationRow(iter) ?? {}) });
    const collectionId = collection?.id ?? req.collectionId;
    executor.setCollectionVariables(
      resolveCollectionVariables(container.collection, collectionId)
    );
    state.lastCollectionId = collectionId;

    const execReq = applyOverrides(toExecutionRequest({ ...request, auth: effectiveAuth }), {
      headers: d.args.headers,
      query: d.args.query,
      body: d.args.body,
      variables: {
        ...state.vars,
        ...(d.args.variables as Record<string, unknown> | undefined),
      },
    });

    if (state.pendingRequestOverrides) {
      applyRequestOverrides(execReq, state.pendingRequestOverrides);
      state.pendingRequestOverrides = undefined;
    }

    const result: ExecutionResult = await executor.execute(execReq, toStringRecord(state.vars), abortCtrl.signal);
    state.lastResult = result;
    const nextRequest = result.nextRequest;

    if (result.modifiedVariables && typeof result.modifiedVariables === 'object') {
      state.vars = { ...result.modifiedVariables };
    }

    const grouping = resolveResultGrouping({ collectionName, folderPath, blockLabel });
    result.folderPath = folderPath;
    result.collectionName = collectionName;
    result.groupPath = grouping.groupPath;
    result.groupType = grouping.groupType;
    result.requestId = req.requestId;
    result.name = req.name;
    const summary = await d.resultStorage.saveResult(iter, result);

    if (!(result.assertions?.length)) d.counters.noAssertionNames.add(req.name);

    const warned = isWarnedResult(result);
    if (result.passed && warned) d.counters.warned++;
    else if (result.passed) d.counters.passed++;
    else d.counters.failed++;

    if (result.response?.statusText === 'Skipped') d.counters.skipped++;

    const completedCount = d.counters.passed + d.counters.warned + d.counters.failed;
    d.observer?.onRequestResult?.({
      result,
      summary,
      iteration: iter,
      completedCount,
      totalRequests: d.getEstimatedTotalRequests(),
      collectionId: req.collectionId,
      collectionName,
      groupPath: grouping.groupPath,
      groupType: grouping.groupType,
    });
    d.observer?.onProgress?.({
      current: completedCount,
      total: d.getEstimatedTotalRequests(),
      passed: d.counters.passed,
      failed: d.counters.failed,
      warned: d.counters.warned,
      skipped: d.counters.skipped,
    });

    if (d.include.includes('perRequest')) {
      d.counters.perRequestResults.push({
        name: req.name,
        requestId: req.requestId,
        iteration: iter,
        status: result.response?.status,
        ok: isSuccessfulExecutionStatus(result.response?.status, execReq.requestType),
        duration: `${result.duration}ms`,
        allPassed: result.passed,
        ...(d.include.includes('consoleOutput') && result.consoleOutput?.length
          ? { consoleOutput: result.consoleOutput }
          : {}),
      });
    }

    if (!result.passed) {
      const requestUrl = result.executedRequest?.url ?? '';
      const requestBody = tryParseJson(result.executedRequest?.body?.content as string)
        ?? result.executedRequest?.body?.content
        ?? null;
      const responseBody = tryParseJson(result.response?.body);
      const failure = {
        name: req.name,
        requestId: req.requestId,
        iteration: iter,
        method: result.executedRequest?.method,
        url: redactUrl(requestUrl),
        requestBody: redactBody(requestBody),
        requestHeaders: redactHeaders(result.executedRequest?.headers ?? {}),
        status: result.response?.status,
        duration: `${result.duration}ms`,
        body: redactBody(responseBody),
        headers: getRedactedResponseHeaders(result.response?.headers),
        cookies: getRedactedCookies(result.response?.cookies),
        failedTests: result.assertions?.filter((a: any) => !a.passed).map((a: any) => ({
          name: a.name,
          ...(a.message ? { message: a.message } : {}),
        })),
        ...(result.error ? { error: result.error } : {}),
        ...(d.include.includes('consoleOutput') && result.consoleOutput?.length
          ? { consoleOutput: result.consoleOutput }
          : {}),
      };
      d.counters.failedResults.push(
        redactSecretValuesDeep(failure, getSecretValues(result.executedRequest)),
      );
      if (d.stopOnError) abortCtrl.abort();
    }

    if (d.delayMs > 0 && !abortCtrl.signal.aborted) {
      await new Promise(r => setTimeout(r, d.delayMs));
    }

    return nextRequest;
  }
}
