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
import { CollectionRequestExecutor } from '../infrastructure/execution/collection-request-executor';
import type { ConsoleOutputCallback } from '../infrastructure/execution/collection-request-executor-interfaces';
import type { ICookieJar, PreRequestScriptContext, ResponseContext } from '../infrastructure/script/interfaces';
import type { SuiteRequest } from '../infrastructure/test-suite/interfaces';
import { redactHeaders } from '../infrastructure/security/sensitive-data-redactor';
import { JUnitReportGenerator } from '../infrastructure/test-suite/junit-report-generator';
import { ResultStorageService } from '../infrastructure/test-suite/result-storage-service';
import type { CollectionRequest, ExecutionRequest, ExecutionResult, RequestAuth, RequestScripts } from '../types/types';
import { evaluateExpression } from '../utils/expression-evaluator';
import { deserializeTypedRecord, deserializeTypedValue, serializeTypedValue } from '../utils/typed-value';
import { findRequestInCollection } from './collection-traversal';
import type { ISuiteRunObserver, SuiteRunDurationStats } from './suite-run-observer';
import * as fs from 'fs';
import * as path from 'path';
import {
  applyOverrides,
  getDirectMaxRequestsLimit,
  getRedactedCookies,
  getRedactedResponseHeaders,
  isSuccessfulExecutionStatus,
  resolveInheritedAuth,
  shouldEnforceMaxRequests,
  shouldGenerateReports,
  toExecutionRequest,
  toStringRecord,
  tryParseJson,
} from './execution-helpers';
import { resolveResultGrouping } from './result-grouping';

type FlowState = {
  vars: Record<string, unknown>;
  lastResult?: ExecutionResult;
  pendingRequestOverrides?: any;
};

type NodeExecutionOutcome = {
  /** `undefined` = continue, `null` = stop the run, string = pm.setNextRequest target. */
  jumpTo?: string | null;
};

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
 * Apply a script's `modifiedRequest` snapshot onto the request that is about to
 * be sent. Shared by standalone pre-script nodes and request-node pre-scripts.
 */
function applyRequestOverrides(target: any, o: any): void {
  if (!o || typeof o !== 'object') {
    return;
  }
  if (o.url) target.url = o.url;
  if (o.method) target.method = o.method;
  if (o.headers && typeof o.headers === 'object') {
    target.headers = { ...(target.headers ?? {}), ...o.headers };
  }
  if (o.body !== undefined) {
    target.body = o.body === null
      ? target.body
      : (typeof o.body === 'string' ? { type: 'raw', format: 'json', content: o.body } : o.body);
  }
  if (o.query && typeof o.query === 'object') {
    target.query = { ...(target.query ?? {}), ...o.query };
  }
  if (o.params && typeof o.params === 'object') {
    target.params = { ...(target.params ?? {}), ...o.params };
  }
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

    // Collection-version drift check: warn if any referenced collection's
    // current version differs from the version pinned in the suite.
    try {
      const collectIds = new Set<string>();
      const walk = (nodes: any[]) => {
        for (const n of nodes || []) {
          if (n && typeof n === 'object') {
            if (n.type === 'request' && n.request?.collectionId) collectIds.add(String(n.request.collectionId));
            if (Array.isArray(n.nodes)) walk(n.nodes);
            if (Array.isArray(n.then)) walk(n.then);
            if (Array.isArray(n.else)) walk(n.else);
            if (Array.isArray(n.elseif)) n.elseif.forEach((b: any) => Array.isArray(b?.nodes) && walk(b.nodes));
            if (Array.isArray(n.cases)) n.cases.forEach((c: any) => Array.isArray(c?.nodes) && walk(c.nodes));
            if (Array.isArray(n.default) && typeof n.default !== 'string') walk(n.default);
            if (Array.isArray(n.defaultNodes)) walk(n.defaultNodes);
          }
        }
      };
      walk(Array.isArray(suite.nodes) ? suite.nodes : []);
      const pinned = (suite.collectionVersions && typeof suite.collectionVersions === 'object') ? suite.collectionVersions : {};
      for (const cid of collectIds) {
        const col = (container.collection as any)?.getCollection?.(cid) ?? (container.collection as any)?.getCollectionById?.(cid);
        if (col && pinned[cid] && col.version && String(col.version) !== String(pinned[cid])) {
          console.warn(`[http-forge] Suite "${suite.name}" pinned collection "${cid}" v${pinned[cid]} but current is v${col.version} — suite may be stale.`);
        }
      }
    } catch {
      // Non-fatal
    }

    const flowState: FlowState = {
      vars: { ...variables }
    };

    // Raw data-file row per iteration (Postman-compatible `pm.iterationData`).
    const iterationRows = new Map<number, Record<string, unknown>>();

    // Progress denominator; assigned once the root graph is known.
    let estimatedTotalRequests = 0;

    function normalizeScript(script: unknown): string | undefined {
      if (typeof script === 'string') {
        return script;
      }

      if (Array.isArray(script)) {
        const lines = script.filter((part): part is string => typeof part === 'string');
        return lines.join('\n');
      }

      return undefined;
    }

    function resolveNodeScriptSource(node: any): unknown {
      if (!node || typeof node !== 'object') {
        return undefined;
      }

      const ref = typeof node.scriptRef === 'string' ? node.scriptRef.trim() : '';
      const explicitExternal = node.storage === 'external';

      // Inline content takes precedence only in inline mode.
      if (!explicitExternal && node.script !== undefined) {
        return node.script;
      }

      // External script file: relative to scripts/ directory. Accepts
      // "setup", "setup.js", "scripts/setup.js" — all resolve to scripts/setup.js.
      if (ref && !ref.includes('{{') && suiteDir) {
        const scriptName = ref.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^scripts\//, '').replace(/\.js$/, '') + '.js';
        try {
          const scriptPath = path.join(suiteDir, 'scripts', scriptName);
          if (fs.existsSync(scriptPath)) {
            return fs.readFileSync(scriptPath, 'utf-8');
          }
        } catch {
          // Fall through to inline lookup
        }
      }

      if (node.script !== undefined) {
        return node.script;
      }

      // Inline library lookup (legacy scriptRef keys).
      if (ref) {
        const library = suite?.scripts;
        if (library && typeof library === 'object') {
          const lib = library as Record<string, unknown>;
          const canonical = ref.replace(/\\/g, '/').replace(/^\.\//, '');
          return lib[ref] ?? lib[canonical] ?? lib[canonical.replace(/^scripts\//, '').replace(/\.js$/, '')];
        }
      }

      return undefined;
    }

    function safeNodeName(node: any): string {
      return node?.name || node?.label || node?.id || 'flow-node';
    }

    function createExpressionContext(node: any, iter: number): Record<string, unknown> {
      const resolvedEnv = container.environmentConfig.getResolvedEnvironment(env);
      const decodedVars = deserializeTypedRecord(flowState.vars as Record<string, unknown>);

      const variablesApi = {
        get: (key: string) => deserializeTypedValue(flowState.vars[key]),
        set: (key: string, value: unknown) => {
          if (typeof key === 'string' && key.trim()) {
            flowState.vars[key] = serializeTypedValue(value);
          }
        },
        unset: (key: string) => {
          if (typeof key === 'string' && key.trim()) {
            delete flowState.vars[key];
          }
        },
        has: (key: string) => Object.prototype.hasOwnProperty.call(flowState.vars, key),
        toObject: () => ({ ...decodedVars })
      };

      const environmentApi = {
        get: (key: string) => deserializeTypedValue(resolvedEnv?.variables?.[key]),
        set: (key: string, value: unknown) => {
          if (typeof key === 'string' && key.trim()) {
            container.environmentConfig.setEnvironmentVariable(key, serializeTypedValue(value), env);
          }
        },
        unset: (key: string) => {
          if (typeof key === 'string' && key.trim()) {
            container.environmentConfig.deleteEnvironmentVariable(key, env);
          }
        },
        clear: () => {
          container.environmentConfig.clearEnvironmentVariables(env);
        }
      };

      const globalsApi = {
        get: (key: string) => deserializeTypedValue(container.environmentConfig.getGlobalVariables()?.[key]),
        set: (key: string, value: unknown) => {
          if (typeof key === 'string' && key.trim()) {
            container.environmentConfig.setGlobalVariable(key, serializeTypedValue(value));
          }
        },
        unset: (key: string) => {
          if (typeof key === 'string' && key.trim()) {
            container.environmentConfig.deleteGlobalVariable(key);
          }
        },
        clear: () => {
          container.environmentConfig.clearGlobalVariables();
        }
      };

      const pmApi = {
        variables: variablesApi,
        environment: environmentApi,
        globals: globalsApi,
        iterationData: {
          get: (key: string) => iterationRows.get(iter)?.[key],
          has: (key: string) => Object.prototype.hasOwnProperty.call(iterationRows.get(iter) ?? {}, key),
          toObject: () => ({ ...(iterationRows.get(iter) ?? {}) })
        }
      };

      return {
        vars: decodedVars,
        lastResult: flowState.lastResult,
        iteration: iter,
        node,
        // All three aliases exposed so conditions can use pm.*, ctx.*, or hf.*
        pm: pmApi,
        ctx: pmApi,
        hf: pmApi
      };
    }

    function evaluateNodeCondition(expression: unknown, node: any, iter: number): boolean {
      if (typeof expression !== 'string' || !expression.trim()) {
        return true;
      }

      const value = evaluateExpression(expression, createExpressionContext(node, iter));
      return Boolean(value);
    }

    function toStringHeaders(headers: Record<string, string | string[]> | undefined): Record<string, string> {
      if (!headers) {
        return {};
      }

      const output: Record<string, string> = {};
      for (const [key, value] of Object.entries(headers)) {
        output[key] = Array.isArray(value) ? value.join('; ') : String(value);
      }
      return output;
    }

    function toResponseContext(result: ExecutionResult): ResponseContext {
      return {
        executedRequest: result.executedRequest,
        status: result.response?.status ?? 0,
        statusText: result.response?.statusText ?? '',
        headers: toStringHeaders(result.response?.headers),
        body: result.response?.body,
        cookies: result.response?.cookies,
        responseTime: result.duration,
        responseSize: typeof result.response?.body === 'string' ? Buffer.byteLength(result.response.body, 'utf8') : 0
      };
    }

    async function runNodeScript(
      script: unknown,
      node: any,
      iter: number,
      phase: 'pre' | 'post',
      options?: { request?: ExecutionRequest; response?: ResponseContext }
    ): Promise<{ modifiedRequest?: any; nextRequest?: string | null }> {
      const sourceCode = normalizeScript(script);
      if (!sourceCode || !sourceCode.trim()) {
        return { modifiedRequest: undefined };
      }

      const resolvedEnv = container.environmentConfig.getResolvedEnvironment(env);
      const initialGlobals = container.environmentConfig.getGlobalVariables();
      const requestContext = {
        url: options?.request?.url ?? flowState.lastResult?.executedRequest?.url ?? 'http://flow.local/node',
        method: options?.request?.method ?? flowState.lastResult?.executedRequest?.method ?? 'GET',
        headers: toStringHeaders(options?.request?.headers as Record<string, string | string[]> | undefined),
        body: options?.request?.body ?? null,
        params: options?.request?.params ?? {},
        query: options?.request?.query ?? {}
      };

      const scriptContext: PreRequestScriptContext = {
        request: requestContext,
        variables: toStringRecord(flowState.vars as Record<string, unknown>),
        environmentVariables: resolvedEnv?.variables || {},
        globals: { ...initialGlobals },
        iterationData: { ...(iterationRows.get(iter) ?? {}) },
        environmentName: env,
        info: {
          eventName: phase === 'post' ? 'test' : 'prerequest',
          requestName: safeNodeName(node),
          requestId: String(node?.id ?? safeNodeName(node)),
          collectionName: suite.name,
          iteration: iter,
          iterationCount: iterations
        },
        onEnvironmentChange: (action: 'set' | 'unset' | 'clear', key?: string, value?: string) => {
          if (action === 'set' && key && value !== undefined) {
            container.environmentConfig.setEnvironmentVariable(key, value, env);
          } else if (action === 'unset' && key) {
            container.environmentConfig.deleteEnvironmentVariable(key, env);
          } else if (action === 'clear') {
            container.environmentConfig.clearEnvironmentVariables(env);
          }
        },
        onGlobalsChange: (action: 'set' | 'unset' | 'clear', key?: string, value?: string) => {
          if (action === 'set' && key && value !== undefined) {
            container.environmentConfig.setGlobalVariable(key, value);
          } else if (action === 'unset' && key) {
            container.environmentConfig.deleteGlobalVariable(key);
          } else if (action === 'clear') {
            container.environmentConfig.clearGlobalVariables();
          }
        }
      };

      const session = container.scriptExecutor.createRequestSession(scriptContext);
      try {
        if (phase === 'post' && options?.response) {
          const postResult = await session.executePostResponse([{ code: sourceCode, filename: 'post-response.js' }], options.response);
          const scriptVariables = postResult.nonGlobalVariables ?? postResult.modifiedVariables;
          if (scriptVariables && typeof scriptVariables === 'object') {
            // Replace the flow snapshot so unset/clear operations do not leave stale keys.
            flowState.vars = { ...scriptVariables };
          }
          return { modifiedRequest: undefined, nextRequest: postResult.nextRequest };
        } else {
          const preResult = await session.executePreRequest([{ code: sourceCode, filename: 'pre-request.js' }]);
          if (!preResult.success) {
            throw new Error(preResult.error || 'Script execution failed');
          }
          const scriptVariables = preResult.nonGlobalVariables ?? preResult.modifiedVariables;
          if (scriptVariables && typeof scriptVariables === 'object') {
            // Replace the flow snapshot so unset/clear operations do not leave stale keys.
            flowState.vars = { ...scriptVariables };
          }
          return { modifiedRequest: preResult.modifiedRequest, nextRequest: preResult.nextRequest };
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Suite ${phase}-script failed on node "${safeNodeName(node)}": ${message}`);
      } finally {
        session.dispose?.();
      }
      return { modifiedRequest: undefined };
    }

    function toFlatRequestRef(node: any): SuiteRequest | undefined {
      const request = node?.type === 'request' && node?.request ? node.request : node;
      if (!request || typeof request !== 'object') {
        return undefined;
      }

      if (!request.collectionId || !request.requestId || !request.name) {
        return undefined;
      }

      return {
        slug: request.slug,
        collectionId: request.collectionId,
        collectionName: request.collectionName ?? '',
        requestId: request.requestId,
        name: request.name,
        method: request.method ?? 'GET',
        folderPath: request.folderPath ?? '',
        enabled: request.enabled,
      };
    }

    /** Name matched by `pm.setNextRequest`. Mirrors the flat-suite first-match rule. */
    function requestNodeName(node: any): string | undefined {
      if (!node || typeof node !== 'object' || node.type !== 'request') {
        return undefined;
      }
      return node.request?.name || node.name;
    }

    function isRequestNode(node: any): boolean {
      if (!node || typeof node !== 'object') {
        return false;
      }

      if (node.type === 'request') {
        return !!toFlatRequestRef(node);
      }

      return !!(node.collectionId && node.requestId && node.name);
    }

    function resolveChildren(node: any, keys: string[]): any[] {
      for (const key of keys) {
        const value = node?.[key];
        if (Array.isArray(value)) {
          return value;
        }
      }
      return [];
    }

    async function executeRequestRef(
      iter: number,
      req: SuiteRequest,
      blockLabel?: string,
      node?: any,
      preScripts?: unknown[]
    ): Promise<string | null | undefined> {
      if (abortCtrl.signal.aborted) {
        return undefined;
      }

      if (req.enabled === false) {
        return undefined;
      }

      if (filter && !filter.some(f => req.name.toLowerCase().includes(f.toLowerCase()))) {
        return undefined;
      }

      let request: CollectionRequest;
      let collectionScripts: RequestScripts | undefined;
      let folderScriptsChain: RequestScripts[] = [];
      let collectionAuth: RequestAuth | undefined;
      let folderAuthChain: RequestAuth[] = [];
      let collectionName: string;
      let folderPath: string;

      if (requestResolver) {
        const resolved = requestResolver.resolveRequestEntry(req);
        if (!resolved) {
          return undefined;
        }
        request = resolved.request;
        collectionScripts = resolved.collectionScripts;
        folderScriptsChain = resolved.folderScriptsChain ?? [];
        collectionAuth = resolved.collectionAuth;
        folderAuthChain = resolved.folderAuthChain ?? [];
        collectionName = resolved.resolvedCollectionName ?? req.collectionName ?? '';
        folderPath = resolved.resolvedFolderPath ?? req.folderPath ?? '';
      } else {
        const collection = container.collection.getCollection(req.collectionId);
        if (!collection) {
          return undefined;
        }

        const found = findRequestInCollection(collection, req.requestId);
        if (!found) {
          return undefined;
        }

        // The loaded collection may be light (metadata only): hydrate heavy
        // fields (body/scripts) before executing. findRequest enriches on demand.
        request = container.collection.findRequest(collection.id, req.requestId) ?? found.request;
        collectionScripts = collection.scripts;
        folderScriptsChain = found.folderScriptsChain;
        collectionAuth = collection.auth;
        folderAuthChain = found.folderAuthChain;
        collectionName = collection.name;
        folderPath = req.folderPath ?? '';
      }

      const effectiveAuth = resolveInheritedAuth(request.auth, folderAuthChain, collectionAuth);

      const executor = new CollectionRequestExecutor(
        container.httpRequest,
        container.scriptExecutor,
        container.environmentConfig,
        container.requestPreparer,
        env,
        cookieJar,
        collectionScripts,
        folderScriptsChain,
        onConsoleOutput,
        collectionName,
        collectionAuth,
        iter,
        iterations,
        container.webSocketClient,
        container.socketIoClient
      );
      executor.setIterationData({ ...(iterationRows.get(iter) ?? {}) });

      const execReq = applyOverrides(toExecutionRequest({ ...request, auth: effectiveAuth }), {
        headers: args.headers,
        query: args.query,
        body: args.body,
        variables: {
          ...flowState.vars,
          ...(args.variables as Record<string, unknown> | undefined)
        }
      });

      // Apply any request mutations captured from a preceding suite pre-script node.
      if (flowState.pendingRequestOverrides) {
        applyRequestOverrides(execReq, flowState.pendingRequestOverrides);
        flowState.pendingRequestOverrides = undefined;
      }

      let nextRequest: string | null | undefined;

      // Run this request node's own pre-request scripts against the resolved
      // request so their `modifiedRequest` mutations take effect before sending.
      if (preScripts && preScripts.length > 0) {
        const preResult = await runNodeScript(preScripts, node, iter, 'pre', { request: execReq as any });
        if (preResult?.modifiedRequest) {
          applyRequestOverrides(execReq, preResult.modifiedRequest);
        }
        if (preResult?.nextRequest !== undefined) {
          nextRequest = preResult.nextRequest;
        }
      }

      const result: ExecutionResult = await executor.execute(execReq, toStringRecord(flowState.vars), abortCtrl.signal);
      flowState.lastResult = result;

      if (result.nextRequest !== undefined) {
        nextRequest = result.nextRequest;
      }

      if (result.modifiedVariables && typeof result.modifiedVariables === 'object') {
        // `modifiedVariables` is a full local snapshot from the script session.
        // Replace instead of merge to honor pm.variables/environment unset/clear.
        flowState.vars = { ...result.modifiedVariables };
      }

      const grouping = resolveResultGrouping({
        collectionName,
        folderPath,
        blockLabel
      });

      result.folderPath = folderPath;
      result.collectionName = collectionName;
      result.groupPath = grouping.groupPath;
      result.groupType = grouping.groupType;
      result.requestId = req.requestId;
      result.name = req.name;
      const summary = await resultStorage.saveResult(iter, result);

      if (!(result.assertions?.length)) {
        noAssertionNames.add(req.name);
      }

      if (result.passed) {
        totalPassed++;
      } else {
        totalFailed++;
      }

      const completedCount = totalPassed + totalFailed;
      observer?.onRequestResult?.({
        result,
        summary,
        iteration: iter,
        completedCount,
        totalRequests: estimatedTotalRequests,
        collectionId: req.collectionId,
        collectionName,
        groupPath: grouping.groupPath,
        groupType: grouping.groupType
      });
      observer?.onProgress?.({
        current: completedCount,
        total: estimatedTotalRequests,
        passed: totalPassed,
        failed: totalFailed,
        skipped: 0
      });

      if (include.includes('perRequest')) {
        perRequestResults.push({
          name: req.name,
          requestId: req.requestId,
          iteration: iter,
          status: result.response?.status,
          ok: isSuccessfulExecutionStatus(result.response?.status, execReq.requestType),
          duration: `${result.duration}ms`,
          allPassed: result.passed,
          ...(include.includes('consoleOutput') && result.consoleOutput?.length
            ? { consoleOutput: result.consoleOutput }
            : {})
        });
      }

      if (!result.passed) {
        failedResults.push({
          name: req.name,
          requestId: req.requestId,
          iteration: iter,
          method: result.executedRequest?.method,
          url: result.executedRequest?.url,
          requestBody: tryParseJson(result.executedRequest?.body?.content as string) ?? result.executedRequest?.body?.content ?? null,
          requestHeaders: redactHeaders(result.executedRequest?.headers ?? {}),
          status: result.response?.status,
          duration: `${result.duration}ms`,
          body: tryParseJson(result.response?.body),
          headers: getRedactedResponseHeaders(result.response?.headers),
          cookies: getRedactedCookies(result.response?.cookies),
          failedTests: result.assertions?.filter((a: any) => !a.passed).map((a: any) => ({
            name: a.name,
            ...(a.message ? { message: a.message } : {})
          })),
          ...(result.error ? { error: result.error } : {}),
          ...(include.includes('consoleOutput') && result.consoleOutput?.length
            ? { consoleOutput: result.consoleOutput }
            : {})
        });
        if (stopOnError) {
          abortCtrl.abort();
        }
      }

      if (delayMs > 0 && !abortCtrl.signal.aborted) {
        await new Promise(r => setTimeout(r, delayMs));
      }

      return nextRequest;
    }

    async function executeNodes(iter: number, nodes: any[], blockLabel?: string): Promise<NodeExecutionOutcome> {
      for (let index = 0; index < nodes.length; index++) {
        if (abortCtrl.signal.aborted) {
          break;
        }
        const outcome = await executeNode(iter, nodes[index], blockLabel);
        if (outcome.jumpTo !== undefined) {
          if (outcome.jumpTo === null) {
            return { jumpTo: null };
          }
          // First-match within this sibling list, including backwards
          // (pm.setNextRequest semantics from the previous flat runner).
          const targetIndex = nodes.findIndex((candidate) => requestNodeName(candidate) === outcome.jumpTo);
          if (targetIndex === -1) {
            return { jumpTo: outcome.jumpTo };
          }
          index = targetIndex - 1;
        }
      }
      return {};
    }

    async function executeNode(iter: number, node: any, blockLabel?: string): Promise<NodeExecutionOutcome> {
      if (!node || typeof node !== 'object') {
        return {};
      }

      if (node.enabled === false) {
        return {};
      }

      if (!evaluateNodeCondition(node.condition, node, iter)) {
        return {};
      }

      if (isRequestNode(node)) {
        const req = toFlatRequestRef(node);
        // Request-node pre-request scripts run inside executeRequestRef so they
        // see the resolved request and their mutations are applied before send.
        const preScripts = Array.isArray(node?.preRequestScript) ? node.preRequestScript : (typeof node?.preRequestScript === 'string' ? [node.preRequestScript] : []);
        let jumpTo = req
          ? await executeRequestRef(iter, req, blockLabel, node, preScripts)
          : undefined;
        // Run suite-level post-response script override (if any) after the request.
        const postScripts = Array.isArray(node?.postResponseScript) ? node.postResponseScript : (typeof node?.postResponseScript === 'string' ? [node.postResponseScript] : []);
        if (postScripts.length > 0 && flowState.lastResult) {
          const post = await runNodeScript(postScripts, node, iter, 'post', {
            response: toResponseContext(flowState.lastResult),
            request: flowState.lastResult.executedRequest as any,
          });
          if (post.nextRequest !== undefined) {
            jumpTo = post.nextRequest;
          }
        }
        return { jumpTo };
      }

      const type = typeof node.type === 'string' ? node.type.toLowerCase() : '';
      const thenNodes = resolveChildren(node, ['then', 'nodes', 'body']);

      if (type === 'block') {
        // Resolve external block: read the file at execution time so external
        // edits are reflected (no persistent content cache).
        let blockNodes = thenNodes;
        // `blockRef` only exists for external blocks; a missing `storage` is a
        // legacy external block, only an explicit `inline` keeps nodes in JSON.
        if (node.storage !== 'inline' && node.blockRef && suiteDir) {
          try {
            const ref = String(node.blockRef).replace(/\\/g, '/').replace(/^\.\//, '');
            const blockRef = ref.startsWith('blocks/')
              ? (ref.endsWith('.block.json') ? ref : `${ref}.block.json`)
              : `blocks/${ref.replace(/\.block\.json$/, '')}.block.json`;
            const blockPath = path.join(suiteDir, blockRef);
            if (fs.existsSync(blockPath)) {
              const blockData = JSON.parse(fs.readFileSync(blockPath, 'utf-8'));
              blockNodes = blockData.nodes || [];
            }
          } catch {
            // Fall through — execute with in-memory nodes
          }
        }
        const nextBlockLabel = typeof node.name === 'string' ? node.name.trim() : '';
        return executeNodes(iter, blockNodes, nextBlockLabel || blockLabel);
      }

      if (type === 'script') {
        const source = resolveNodeScriptSource(node);
        const phase = node.phase === 'post' ? 'post' : 'pre';
        const options = phase === 'post' && flowState.lastResult
          ? { response: toResponseContext(flowState.lastResult), request: flowState.lastResult.executedRequest as any }
          : undefined;
        const result = await runNodeScript(source, node, iter, phase, options);
        if (phase === 'pre' && result?.modifiedRequest) {
          flowState.pendingRequestOverrides = result.modifiedRequest;
        }
        return { jumpTo: result.nextRequest };
      }

      if (type === 'if') {
        const ifExpr = typeof node.if === 'string' ? node.if : node.condition;
        if (evaluateNodeCondition(ifExpr, node, iter)) {
          return executeNodes(iter, thenNodes, blockLabel);
        }

        if (Array.isArray(node.elseif)) {
          for (const branch of node.elseif) {
            if (evaluateNodeCondition(branch?.condition, branch, iter)) {
              return executeNodes(iter, resolveChildren(branch, ['then', 'nodes', 'body']), blockLabel);
            }
          }
        }

        return executeNodes(iter, resolveChildren(node, ['else', 'elseNodes']), blockLabel);
      }

      if (type === 'switch') {
        const switchValue = evaluateExpression(String(node.expression ?? ''), createExpressionContext(node, iter));

        if (Array.isArray(node.cases)) {
          for (const caseNode of node.cases) {
            const caseMatches = Object.prototype.hasOwnProperty.call(caseNode ?? {}, 'equals')
              ? caseNode.equals === switchValue
              : evaluateNodeCondition(caseNode?.condition, caseNode, iter);
            if (caseMatches) {
              return executeNodes(iter, resolveChildren(caseNode, ['then', 'nodes', 'body']), blockLabel);
            }
          }
        }

        return executeNodes(iter, resolveChildren(node, ['default', 'defaultNodes']), blockLabel);
      }

      if (type === 'while') {
        const loopCondition = typeof node.while === 'string' ? node.while : node.condition;
        const maxIterations = Math.max(1, Math.min(10_000, Number(node.maxIterations ?? maxNodeLoopIterations)));
        let count = 0;
        while (evaluateNodeCondition(loopCondition, node, iter)) {
          count += 1;
          if (count > maxIterations) {
            throw new Error(`Suite while loop exceeded maxIterations (${maxIterations}) on node "${safeNodeName(node)}"`);
          }
          const outcome = await executeNodes(iter, thenNodes, blockLabel);
          if (outcome.jumpTo !== undefined) {
            return outcome;
          }
          if (abortCtrl.signal.aborted) {
            break;
          }
        }
        return {};
      }

      if (type === 'for') {
        const maxIterations = Math.max(1, Math.min(10_000, Number(node.maxIterations ?? maxNodeLoopIterations)));
        const initScript = normalizeScript(node.init);
        const updateScript = normalizeScript(node.update);
        // loopCondition is the canonical field; fall back to legacy condition field for old suites
        const conditionExpr = typeof (node as any).loopCondition === 'string' && (node as any).loopCondition.trim()
          ? (node as any).loopCondition
          : typeof node.condition === 'string' && node.condition.trim()
            ? node.condition
            : 'true';

        if (initScript) {
          await runNodeScript(initScript, node, iter, 'pre');
        }

        let count = 0;
        while (evaluateNodeCondition(conditionExpr, node, iter)) {
          count += 1;
          if (count > maxIterations) {
            throw new Error(`Suite for loop exceeded maxIterations (${maxIterations}) on node "${safeNodeName(node)}"`);
          }

          const outcome = await executeNodes(iter, thenNodes, blockLabel);
          if (outcome.jumpTo !== undefined) {
            return outcome;
          }
          if (abortCtrl.signal.aborted) {
            break;
          }

          if (updateScript) {
            await runNodeScript(updateScript, node, iter, 'post');
          }
        }
        return {};
      }

      // Unknown node type with nested children: execute as a generic block.
      if (thenNodes.length > 0) {
        return executeNodes(iter, thenNodes, blockLabel);
      }
      return {};
    }

    function countEligibleRequests(nodes: any[]): number {
      let count = 0;
      const stack = [...nodes];
      while (stack.length > 0) {
        const node = stack.pop();
        if (!node || typeof node !== 'object' || node.enabled === false) {
          continue;
        }

        if (isRequestNode(node)) {
          const req = toFlatRequestRef(node);
          if (req && (!filter || filter.some(f => req.name.toLowerCase().includes(f.toLowerCase())))) {
            count += 1;
          }
          continue;
        }

        for (const key of ['nodes', 'then', 'body', 'else', 'elseNodes', 'default', 'defaultNodes']) {
          if (Array.isArray(node[key])) {
            stack.push(...node[key]);
          }
        }

        if (Array.isArray(node.elseif)) {
          for (const branch of node.elseif) {
            if (Array.isArray(branch?.nodes)) {
              stack.push(...branch.nodes);
            }
            if (Array.isArray(branch?.then)) {
              stack.push(...branch.then);
            }
          }
        }

        if (Array.isArray(node.cases)) {
          for (const caseNode of node.cases) {
            if (Array.isArray(caseNode?.nodes)) {
              stack.push(...caseNode.nodes);
            }
            if (Array.isArray(caseNode?.then)) {
              stack.push(...caseNode.then);
            }
          }
        }
      }
      return count;
    }

    /**
     * Estimate the enabled request count for progress reporting. Branch nodes
     * contribute their largest branch; loops contribute `maxIterations` passes.
     * This is only a denominator — the actual executed count is reported by
     * `onRequestResult`.
     */
    function estimateEnabledRequestNodes(nodes: any[]): number {
      let count = 0;
      for (const node of nodes || []) {
        if (!node || typeof node !== 'object' || node.enabled === false) {
          continue;
        }
        if (isRequestNode(node)) {
          count += 1;
          continue;
        }

        const type = typeof node.type === 'string' ? node.type.toLowerCase() : '';
        if (type === 'if') {
          const branchCounts: number[] = [estimateEnabledRequestNodes(resolveChildren(node, ['then', 'nodes', 'body']))];
          if (Array.isArray(node.elseif)) {
            for (const branch of node.elseif) {
              branchCounts.push(estimateEnabledRequestNodes(resolveChildren(branch, ['then', 'nodes', 'body'])));
            }
          }
          branchCounts.push(estimateEnabledRequestNodes(resolveChildren(node, ['else', 'elseNodes'])));
          count += Math.max(...branchCounts, 0);
          continue;
        }

        if (type === 'switch') {
          const branchCounts: number[] = [];
          if (Array.isArray(node.cases)) {
            for (const caseNode of node.cases) {
              branchCounts.push(estimateEnabledRequestNodes(resolveChildren(caseNode, ['then', 'nodes', 'body'])));
            }
          }
          branchCounts.push(estimateEnabledRequestNodes(resolveChildren(node, ['default', 'defaultNodes'])));
          count += Math.max(...branchCounts, 0);
          continue;
        }

        if (type === 'while' || type === 'for') {
          const perLoop = estimateEnabledRequestNodes(resolveChildren(node, ['then', 'nodes', 'body']));
          const configured = Number(node.maxIterations);
          const loopIterations = Number.isFinite(configured) && configured > 0
            ? Math.max(1, Math.min(10_000, Math.floor(configured)))
            : 1;
          count += perLoop * loopIterations;
          continue;
        }

        count += estimateEnabledRequestNodes(resolveChildren(node, ['then', 'nodes', 'body']));
      }
      return count;
    }

    const rootNodes: any[] = Array.isArray(suite.nodes)
      ? suite.nodes
      : Array.isArray(suite.requests)
        ? suite.requests.map((request: any) => ({ type: 'request', request }))
        : [];

    const eligibleRequestCount = countEligibleRequests(rootNodes);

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
      return executeNodes(iter, rootNodes);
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
          total: totalPassed + totalFailed,
          passed: totalPassed,
          failed: totalFailed,
          skipped: 0,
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

    // Compute latency percentiles from all stored results
    const durationMs = toDurationStats();

    const out: Record<string, unknown> = {
      [summaryKey]: suite.name,
      environment: env,
      summary: {
        total: totalPassed + totalFailed,
        passed: totalPassed,
        failed: totalFailed,
        ...(iterations > 1 ? { iterations } : {}),
        ...(concurrency > 1 ? { concurrency } : {}),
        allPassed: totalFailed === 0,
        ...(durationMs ? { durationMs } : {})
      }
    };

    if (totalFailed > 0 || include.includes('failedOnly')) {
      out.failedRequests = failedResults;
    }

    if (include.includes('perRequest')) {
      out.results = perRequestResults;
    }

    if (reportPath !== null) {
      out.report = {
        uri: `file://${reportPath}`,
        hint: 'Click the URI to open the HTML report in your browser'
      };
    }

    if (junitPath !== null) {
      out.junitReport = { path: junitPath };
    }

    // Suggest assertion prompts when requests have no pm.test() coverage
    if (noAssertionNames.size > 0) {
      const uniqueTotal = Math.max(eligibleRequestCount, 1);
      const noAssertCount = noAssertionNames.size;
      const examples = Array.from(noAssertionNames).slice(0, 5);
      out.noAssertionExamples = examples; // carried over to async record
      const suiteName = suite.name;
      if (noAssertCount / uniqueTotal > 0.5) {
        out._suggestions = [
          `${noAssertCount}/${uniqueTotal} requests have no pm.test() assertions. ` +
          `Invoke the "review-collection" prompt (collection="${suiteName}") ` +
          `for a full coverage analysis and to identify assertion gaps.`
        ];
      } else {
        const exampleList = examples.map((n) => `"${n}"`).join(', ');
        out._suggestions = [
          `${noAssertCount} request(s) have no pm.test() assertions: ${exampleList}. ` +
          `Invoke the "suggest-assertions" prompt (collection="${suiteName}") ` +
          `to generate test coverage for them.`
        ];
      }
    }

    return out;
  }
}
