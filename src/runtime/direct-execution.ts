/**
 * Direct Execution APIs
 * 
 * Execute requests, collections, and suites without requiring MCP server.
 * Uses shared execution logic from core executors.
 * 
 * This module is intentionally thin: it holds only the public entry points
 * (`runRequest` / `runCollection` / `runFolder` / `runSuite`) plus the
 * collection/folder resolution glue. The heavy lifting lives in:
 * - `suite-executor.ts` — the suite node-graph flow engine
 * - `execution-helpers.ts` — request conversion, overrides, auth, redaction
 * - `collection-traversal.ts` — collection tree walking
 * 
 * Used by:
 * - CLI commands (run-request, run-collection, run-suite)
 * - Third-party Node apps that want to execute HTTP Forge collections programmatically
 */

import type { ServiceContainer } from '../di/service-container';
import { buildCompositeSuite, buildCompositeSuiteId, materializeExternalContent, resolveSuiteDirectory } from '../infrastructure/test-suite/external-content';
import { InMemoryCookieJar } from '../infrastructure/cookie/in-memory-cookie-jar';

import { JUnitReportGenerator } from '../infrastructure/test-suite/junit-report-generator';
import { ResultStorageService } from '../infrastructure/test-suite/result-storage-service';
import type { Collection } from '../types/collection';
import type { TestSuite } from '../infrastructure/test-suite/interfaces';
import { TestSuiteStore } from '../infrastructure/test-suite/test-suite-store';
import * as path from 'path';
import type { ExecutionResult } from '../types/types';
import {
  findRequestInCollection,
  filterByFolderPath,
  flattenCollection,
  slugifyFolderPath,
} from './collection-traversal';
import {
  applyOverrides,
  disposeContainerResources,
  getRedactedCookies,
  getRedactedResponseHeaders,
  isSuccessfulExecutionStatus,
  resolveInheritedAuth,
  sanitizeIdPart,
  shouldGenerateReports,
  toExecutionRequest,
  toStringRecord,
  tryParseJson,
} from './execution-helpers';
import { createNodeContainer } from './node-bootstrap';
import type { ResolutionInfo } from './ref-resolver';
import {
  resolveCollectionRef,
  resolveFolderRef,
  resolveRequestRef,
} from './ref-resolver';
import { resolveResultGrouping } from './result-grouping';
import type {
  RunCollectionOptions,
  RunRequestOptions,
  RunSuiteOptions,
  RunSuitesOptions
} from './runtime-contracts';
import { SuiteExecutor } from './suite-executor';
import { discoverHookChain, loadSuiteFromFile, resolveHookPath } from '../infrastructure/test-suite/hook-discovery';
import { materializeEmbeddedRequests } from '../infrastructure/test-suite/external-content';

/**
 * Resolve the target collection from run options, accepting either an exact
 * `collectionId` or a `collectionRef` (id/slug/name). Reports ref resolution
 * via `onResolve`.
 */
function resolveCollectionForRun(
  collectionService: ServiceContainer['collection'],
  options: {
    collectionId?: string;
    collectionRef?: string;
    onResolve?: (info: ResolutionInfo) => void;
  }
): Collection {
  if (options.collectionId) {
    const collection = collectionService.getCollection(options.collectionId);
    if (!collection) {
      throw new Error(`Collection "${options.collectionId}" not found`);
    }
    return collection;
  }

  if (options.collectionRef) {
    const { collection, tier } = resolveCollectionRef(
      collectionService.getAllCollections(),
      options.collectionRef
    );
    options.onResolve?.({ kind: 'collection', value: options.collectionRef, tier, id: collection.id });
    return collection;
  }

  throw new Error('A collection reference is required (collectionId or collectionRef)');
}

/**
 * Resolve the optional folder scope from run options, accepting either an exact
 * `folderPath` (folder names) or a `folderRef` (id/slug/name slash path).
 * Returns the folder-name path or undefined when no folder scope is given.
 */
function resolveFolderForRun(
  collection: Collection,
  options: {
    folderPath?: string;
    folderRef?: string;
    onResolve?: (info: ResolutionInfo) => void;
  }
): string | undefined {
  if (options.folderPath) {
    return options.folderPath;
  }
  if (options.folderRef) {
    const { folderPath } = resolveFolderRef(collection, options.folderRef);
    options.onResolve?.({ kind: 'folder', value: options.folderRef, tier: 'name', id: folderPath, path: folderPath });
    return folderPath;
  }
  return undefined;
}

/**
 * Execute a single request without MCP server overhead.
 * Returns typed result; never calls process.exit.
 */
export async function runRequest(options: RunRequestOptions): Promise<unknown> {
  const ownsContainer = !options.container;
  const container = options.container ?? createNodeContainer(options.workspaceFolder);
  const include = options.include ?? [];
  const reporters = options.reporters ?? [];
  const wantJUnit = reporters.includes('junit');
  const generateReports = shouldGenerateReports(include, reporters);

  try {
    container.scriptExecutor?.beginRun?.();
    const collectionService = container.collection;
    const collection = resolveCollectionForRun(collectionService, options);

    // Resolve optional folder scope (narrows request name resolution).
    const folderScope = resolveFolderForRun(collection, options);

    let requestId = options.requestId;
    if (!requestId) {
      if (!options.requestRef) {
        throw new Error('A request reference is required (requestId or requestRef)');
      }
      const resolved = resolveRequestRef(collection, options.requestRef, folderScope);
      requestId = resolved.request.id;
      options.onResolve?.({
        kind: 'request',
        value: options.requestRef,
        tier: resolved.tier,
        id: requestId,
        path: resolved.folderPath ? `${resolved.folderPath}/${resolved.request.name}` : resolved.request.name,
      });
    }

    const found = findRequestInCollection(collection, requestId);
    if (!found) {
      throw new Error(`Request "${requestId}" not found in collection "${collection.name}"`);
    }
    // The loaded collection may be light (metadata only): hydrate heavy
    // fields (body/scripts) before executing. findRequest enriches on demand.
    const hydrated = collectionService.findRequest(collection.id, requestId);
    const request = hydrated ?? found.request;

    const effectiveAuth = resolveInheritedAuth(request.auth, found.folderAuthChain, collection.auth);

    const env = options.environment || container.environmentConfig.getSelectedEnvironment();
    const execReq = applyOverrides(toExecutionRequest({ ...request, auth: effectiveAuth }), {
      headers: options.headers,
      query: options.query,
      body: options.body,
      variables: options.variables,
      method: options.method,
      url: options.url,
      scripts: options.scripts,
      settings: options.settings
    });

    const executor = container.collectionRequestExecutorFactory.create({
      environment: env,
      collectionScripts: collection.scripts,
      folderScriptsChain: found.folderScriptsChain,
      collectionName: collection.name,
      collectionAuth: collection.auth,
      cookieJar: options.cookieJar ?? new InMemoryCookieJar(),
      webSocketClient: container.webSocketClient,
      socketIoClient: container.socketIoClient,
    });

    const result: ExecutionResult = await executor.execute(execReq, toStringRecord(options.variables));

    const grouping = resolveResultGrouping({
      collectionName: collection.name,
      folderPath: found.folderPath,
    });

    result.folderPath = found.folderPath;
    result.collectionName = collection.name;
    result.groupPath = grouping.groupPath;
    result.groupType = grouping.groupType;

    let reportPath: string | null = null;
    let junitPath: string | null = null;
    if (generateReports || wantJUnit) {
      const resultStorage = new ResultStorageService(container.config);
      const suiteId = `request-${sanitizeIdPart(collection.id)}-${sanitizeIdPart(requestId)}`;
      const suiteName = `Request: ${found.request.name}`;

      const runId = await resultStorage.initializeRun(
        suiteId,
        suiteName,
        env,
        { iterations: 1, delayBetweenRequests: 0, stopOnError: true },
        {
          targetType: 'collection',
          targetName: collection.name,
          collectionName: collection.name,
          folderPath: found.folderPath || undefined,
        }
      );
      await resultStorage.saveResult(1, result);
      reportPath = await resultStorage.finalizeRun('completed', generateReports);

      if (wantJUnit) {
        try {
          junitPath = await new JUnitReportGenerator(resultStorage.getBasePath()).generate(suiteId, runId);
        } catch (e) {
          console.warn('[direct-execution] JUnit report generation failed:', e);
        }
      }
    }

    const responseHeaders = getRedactedResponseHeaders(result.response?.headers);
    const responseCookies = getRedactedCookies(result.response?.cookies);

    // Aggregate script console output so callers (CLI runner, MCP) can display it.
    const scriptConsoleOutput = [
      ...(result.preScriptResult?.consoleOutput ?? []),
      ...(result.postScriptResult?.consoleOutput ?? []),
    ];
    if (scriptConsoleOutput.length > 0) {
      result.consoleOutput = scriptConsoleOutput;
    }

    return {
      request: found.request.name,
      executedRequest: result.executedRequest,
      status: result.response?.status || 0,
      ok: isSuccessfulExecutionStatus(result.response?.status, execReq.requestType),
      duration: `${result.duration}ms`,
      responseTime: result.response?.time ?? result.duration,
      body: tryParseJson(result.response?.body),
      allPassed: result.passed,
      warned: result.warned === true,
      assertions: result.assertions?.map(a => ({ name: a.name, passed: a.passed, status: a.status, message: a.message })),
      ...(include.includes('headers') ? { headers: responseHeaders } : {}),
      ...(include.includes('cookies') ? { cookies: responseCookies } : {}),
      ...(include.includes('tests')
        ? {
          tests: result.assertions?.map(a => ({
            name: a.name,
            passed: a.passed,
            status: a.status,
            ...(a.message ? { message: a.message } : {})
          }))
        }
        : {}),
      ...(Object.keys(result.modifiedVariables ?? {}).length ? { modifiedVariables: result.modifiedVariables } : {}),
      ...(include.includes('consoleOutput') && result.consoleOutput?.length
        ? { consoleOutput: result.consoleOutput }
        : {}),
      ...(reportPath !== null
        ? {
          report: {
            uri: `file://${reportPath}`,
            hint: 'Click the URI to open the HTML report in your browser'
          }
        }
        : {}),
      ...(junitPath !== null ? { junitReport: { path: junitPath } } : {}),
      ...(result.error ? { error: result.error } : {})
    };
  } catch (err) {
    throw err;
  } finally {
    container.scriptExecutor?.endRun?.();
    if (ownsContainer) disposeContainerResources(container);
  }
}

/**
 * Execute a collection without MCP server overhead.
 * Runs all enabled requests in sequence.
 * Returns typed result; never calls process.exit.
 */
export async function runCollection(options: RunCollectionOptions): Promise<unknown> {
  const container = createNodeContainer(options.workspaceFolder);

  try {
    container.scriptExecutor?.beginRun?.();
    const collectionService = container.collection;
    const collection = resolveCollectionForRun(collectionService, options);

    const folderPath = resolveFolderForRun(collection, options);

    const flat = flattenCollection(collection);
    const scoped = filterByFolderPath(flat, folderPath, options.recursive);

    if (scoped.length === 0) {
      if (folderPath) {
        throw new Error(
          `No requests found under folder "${folderPath}" in collection "${collection.name}"`
        );
      }
      // Empty collection: fall through with no requests (executeSuite handles it).
    }

    const suiteRequests = scoped.map(({ request, folderPath: fp }) => ({
      id: request.id,
      slug: request.id.toLowerCase().replace(/\s+/g, '-'),
      collectionId: collection.id,
      requestId: request.id,
      name: request.name,
      method: request.method,
      collectionName: collection.name,
      folderPath: fp,
      enabled: true
    }));

    const tempSuite = {
      id: folderPath
        ? `temp-${collection.id}-${slugifyFolderPath(folderPath)}`
        : `temp-${collection.id}`,
      name: folderPath
        ? `${collection.name} / ${folderPath}`
        : collection.name,
      requests: suiteRequests,
      config: {
        iterations: 1,
        delay: 0,
        stopOnError: options.stopOnError ?? false,
        readFromSharedSession: false,
        writeToSharedSession: false,
        loadPersistedEnvironmentValues: false,
        usePersistentCookieJar: false
      },
      isTemporary: true,
      createdAt: Date.now(),
      updatedAt: Date.now()
    };

    return new SuiteExecutor(container).execute(tempSuite, {
      environment: options.environment,
      iterations: options.iterations,
      stopOnError: options.stopOnError,
      delay: options.delay,
      requestFilter: undefined,
      include: options.include,
      reporters: options.reporters,
      concurrency: options.concurrency,
      variables: options.variables,
      onConsoleOutput: options.onConsoleOutput,
      observer: options.observer,
      abortSignal: options.abortSignal
    }, 'collection');
  } catch (err) {
    throw err;
  } finally {
    container.scriptExecutor?.endRun?.();
    disposeContainerResources(container);
  }
}

/**
 * Execute the requests under a specific folder of a collection without MCP
 * server overhead. Thin wrapper over {@link runCollection} that scopes the run
 * to `options.folderPath` (recursively by default). Returns the same result
 * shape as a collection run.
 */
export async function runFolder(
  options: RunCollectionOptions & ({ folderPath: string } | { folderRef: string })
): Promise<unknown> {
  return runCollection({ recursive: true, ...options });
}

/**
 * Build composite run nodes with folder-level hook bracketing (deduped).
 * Setups fire root-first, teardowns leaf-first, each at most once per folder.
 */
function buildCompositeNodesWithHooks(suites: any[], suitesDir: string): any[] {
  const byFolder = new Map<string, any[]>();
  for (const s of suites) {
    const f = s.folderPath || '';
    if (!byFolder.has(f)) byFolder.set(f, []);
    byFolder.get(f)!.push(s);
  }
  const allFolders = new Set<string>();
  for (const f of byFolder.keys()) {
    let cur = f;
    while (cur) { allFolders.add(cur); const i = cur.lastIndexOf('/'); cur = i === -1 ? '' : cur.slice(0, i); }
    allFolders.add('');
  }
  const nodes: any[] = [];
  function runFolder(folder: string) {
    const setup = resolveHookPath(suitesDir, folder, '_setup');
    if (setup) nodes.push({ type: 'suite', name: '_setup', suitePath: setup, enabled: true });
    const children = [...allFolders].filter(f => {
      if (f === folder) return false;
      const parent = f.includes('/') ? f.slice(0, f.lastIndexOf('/')) : '';
      return parent === folder;
    }).sort();
    for (const c of children) runFolder(c);
    const suitesHere = (byFolder.get(folder) || []).sort((a: any, b: any) => String(a.name).localeCompare(String(b.name)));
    for (const s of suitesHere) {
      const suiteDir = s.suiteDirOverride ?? resolveSuiteDirectory(suitesDir, s);
      nodes.push({
        type: 'block',
        name: s.name,
        continueOnError: true,
        enabled: true,
        nodes: [
          { type: 'script', name: 'Isolate: reset shared state', phase: 'pre', script: ['pm.variables.clear();', 'pm.cookies.clear();'], enabled: true },
          ...materializeEmbeddedRequests(materializeExternalContent((s.nodes ?? []) as any[], suiteDir, s.scripts), suiteDir),
        ],
      });
    }
    const teardown = resolveHookPath(suitesDir, folder, '_teardown');
    if (teardown) nodes.push({ type: 'suite', name: '_teardown', suitePath: teardown, enabled: true });
  }
  runFolder('');
  return nodes;
}

/**
 * Execute multiple test suites as a single combined run.
 * Suites are wrapped in block nodes (one per suite) so results are grouped.
 * Returns typed result; never calls process.exit.
 */
export async function runSuites(options: RunSuitesOptions): Promise<unknown> {
  const container = createNodeContainer(options.workspaceFolder);

  try {
    container.scriptExecutor?.beginRun?.();
    const testSuiteService = container.testSuite;
    const configService = container.config;
    const suitesDir = configService?.getSuitesPath?.() ?? '';

    const suiteIds = options.suiteIds ?? [];
    if (suiteIds.length === 0) {
        throw new Error('At least one suite ID is required');
    }

    const suites: TestSuite[] = [];
    for (const id of suiteIds) {
        const suite = await testSuiteService.getSuite(id);
        if (suite) suites.push(suite);
    }

    if (suites.length === 0) {
        throw new Error('No suites found for the given IDs');
    }

    // Build composite suite with folder-level hook bracketing (deduped).
    const compositeNodes = buildCompositeNodesWithHooks(suites, suitesDir);
    const compositeSuite: TestSuite = {
        id: buildCompositeSuiteId(suites.map((s) => s.id)),
        name: options.name ?? suites.map(s => s.name).join(' + '),
        nodes: compositeNodes as any,
        config: { iterations: 1, delayBetweenRequests: 0, stopOnError: false, readFromSharedSession: false, writeToSharedSession: false, loadPersistedEnvironmentValues: false, usePersistentCookieJar: false } as any,
        isTemporary: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    } as any;
    // apply runtime config overrides
    compositeSuite.config = {
        iterations: options.iterations ?? 1,
        delayBetweenRequests: options.delay ?? 0,
        stopOnError: options.stopOnError ?? false,
        readFromSharedSession: false,
        writeToSharedSession: false,
        loadPersistedEnvironmentValues: false,
        usePersistentCookieJar: false,
    } as any;

    return new SuiteExecutor(container).execute(compositeSuite, {
        environment: options.environment,
        iterations: options.iterations,
        stopOnError: options.stopOnError,
        delay: options.delay,
        requestFilter: options.requestFilter,
        include: options.include,
        reporters: options.reporters,
        concurrency: options.concurrency,
        variables: options.variables,
        abortSignal: options.abortSignal,
        cookieJar: options.cookieJar,
        dataRows: options.dataRows,
        onConsoleOutput: options.onConsoleOutput,
        observer: options.observer,
        maxNodeLoopIterations: options.maxNodeLoopIterations
    }, 'suite');
  } catch (err) {
    throw err;
  } finally {
    container.scriptExecutor?.endRun?.();
    disposeContainerResources(container);
  }
}

/**
 * Execute a test suite without MCP server overhead.
 * Returns typed result; never calls process.exit.
 */
export async function runSuite(options: RunSuiteOptions): Promise<unknown> {
  const container = createNodeContainer(options.workspaceFolder);

  try {
    container.scriptExecutor?.beginRun?.();
    const testSuiteService = container.testSuite;
    const suite = await testSuiteService.getSuite(options.suiteId);

    if (!suite) {
      throw new Error(`Test suite "${options.suiteId}" not found`);
    }

    // Construct suite directory path for external script resolution
    const configService = (container as any).config;
    const suitesDir = configService?.getSuitesPath?.() ?? '';
    // Supports both the new format (`<suites>/[folder/]<id>/suite.json`) and the
    // legacy flat format (`<suites>/[folder/]<id>.suite.json`).
    const suiteDir = resolveSuiteDirectory(suitesDir, suite);

    // Resolve suite requests through the store so folder-based suites execute
    // their embedded request copies (and request-level scripts) instead of the
    // live collection version.
    const suiteStore = new TestSuiteStore(container.collection);
    suiteStore.setSuite(suite);
    suiteStore.setSuiteDir(suiteDir);

    const args = {
      environment: options.environment,
      iterations: options.iterations,
      stopOnError: options.stopOnError,
      delay: options.delay,
      requestFilter: options.requestFilter,
      include: options.include,
      reporters: options.reporters,
      concurrency: options.concurrency,
      variables: options.variables,
      abortSignal: options.abortSignal,
      cookieJar: options.cookieJar,
      dataRows: options.dataRows,
      onConsoleOutput: options.onConsoleOutput,
      observer: options.observer,
      maxNodeLoopIterations: options.maxNodeLoopIterations
    };

    // Folder-level hook suites: bracket the suite with its hook chain.
    const { setups, teardowns } = discoverHookChain(suitesDir, suite.folderPath || '');
    let primaryResult: unknown;
    try {
      for (const setupPath of setups) {
        const hookSuite = loadSuiteFromFile(setupPath);
        if (!hookSuite) continue;
        const hookStore = new TestSuiteStore(container.collection);
        hookStore.setSuite(hookSuite);
        hookStore.setSuiteDir(path.dirname(setupPath));
        await new SuiteExecutor(container, path.dirname(setupPath), hookStore).execute(hookSuite, args, 'suite');
        console.log('[DEBUG runSuite] setup executed');
      }
      primaryResult = await new SuiteExecutor(container, suiteDir, suiteStore).execute(suite, args, 'suite');
    } finally {
      for (const teardownPath of teardowns) {
        const hookSuite = loadSuiteFromFile(teardownPath);
        if (!hookSuite) continue;
        const hookStore = new TestSuiteStore(container.collection);
        hookStore.setSuite(hookSuite);
        hookStore.setSuiteDir(path.dirname(teardownPath));
        await new SuiteExecutor(container, path.dirname(teardownPath), hookStore).execute(hookSuite, args, 'suite');
      }
    }
    return primaryResult;
  } catch (err) {
    throw err;
  } finally {
    container.scriptExecutor?.endRun?.();
    disposeContainerResources(container);
  }
}
