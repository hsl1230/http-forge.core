import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '../infrastructure/config/config-service';
import { ScriptExecutor } from '../infrastructure/script/script-executor';
import { CollectionRequestExecutor } from '../infrastructure/execution/collection-request-executor';
import type { CollectionRequest, ExecutionRequest } from '../types/types';
import type { ResolvedEnvironment } from '../types/environment-config';
import type { IEnvironmentConfigService } from '../types/environment-config';

vi.mock('../runtime/node-bootstrap', () => ({
    createNodeContainer: vi.fn(),
}));

import { runSuite } from '../runtime/direct-execution';
import { createNodeContainer } from '../runtime/node-bootstrap';
import { SuiteExecutor } from '../runtime/suite-executor';
import type { ISuiteRunObserver } from '../runtime/suite-run-observer';
import { buildCompositeSuite } from '../infrastructure/test-suite/composite-plan';

interface FakeCollection {
    id: string;
    name: string;
    items: any[];
    scripts?: any;
    auth?: any;
    findRequest: (collectionId: string, requestId: string) => CollectionRequest | undefined;
}

function createRequest(overrides: Partial<CollectionRequest> = {}): CollectionRequest {
    return {
        id: 'req-1',
        name: 'Request One',
        method: 'GET',
        url: 'http://example.test/one',
        ...overrides,
    } as CollectionRequest;
}

function createSuite(overrides: Record<string, unknown> = {}) {
    return {
        id: 'suite-observer',
        name: 'Suite Observer Test',
        requests: [],
        nodes: [],
        config: {
            iterations: 1,
            delayBetweenRequests: 0,
            stopOnError: false,
            readFromSharedSession: false,
            writeToSharedSession: false,
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...overrides,
    };
}

function requestNode(request: Record<string, unknown>, overrides: Record<string, unknown> = {}) {
    return {
        type: 'request',
        request: {
            collectionId: 'col-1',
            collectionName: 'Collection One',
            folderPath: '',
            ...request,
        },
        ...overrides,
    };
}

describe('SuiteExecutor observer and flow hooks', () => {
    const workspaces: string[] = [];
    const suitesByWorkspace = new Map<string, any>();
    const collectionsByWorkspace = new Map<string, Map<string, FakeCollection>>();
    let executedUrls: string[];
    let capturedVariables: Record<string, unknown>[];
    let consoleBatches: Array<{ output: string[]; phase: string }>;
    let fakeHttp: { buildUrl: (url: string) => string; execute: (options: any) => Promise<any> };

    afterEach(() => {
        for (const workspace of workspaces) {
            fs.rmSync(workspace, { recursive: true, force: true });
        }
        workspaces.length = 0;
        suitesByWorkspace.clear();
        collectionsByWorkspace.clear();
        vi.clearAllMocks();
    });

    beforeEach(() => {
        executedUrls = [];
        capturedVariables = [];
        consoleBatches = [];

        fakeHttp = {
            buildUrl: (url: string) => url,
            execute: async (options: any) => {
                executedUrls.push(options.url);
                return {
                    status: 200,
                    statusText: 'OK',
                    headers: {},
                    body: '{}',
                    time: 1,
                    cookies: [],
                };
            },
        };

        (createNodeContainer as any).mockImplementation((workspaceFolder: string) => {
            const globals: Record<string, string> = {};
            const envVars: Record<string, string> = {};
            const collections = collectionsByWorkspace.get(workspaceFolder) ?? new Map<string, FakeCollection>();

            const environmentConfig = {
                getSelectedEnvironment: () => 'dev',
                getResolvedEnvironment: () => ({ variables: { ...envVars } }),
                setEnvironmentVariable: (key: string, value: string) => { envVars[key] = value; },
                deleteEnvironmentVariable: (key: string) => { delete envVars[key]; },
                clearEnvironmentVariables: () => {
                    for (const key of Object.keys(envVars)) delete envVars[key];
                },
                getGlobalVariables: () => ({ ...globals }),
                setGlobalVariable: (key: string, value: string) => { globals[key] = value; },
                deleteGlobalVariable: (key: string) => { delete globals[key]; },
                clearGlobalVariables: () => {
                    for (const key of Object.keys(globals)) delete globals[key];
                },
                dispose: () => {},
            } as unknown as IEnvironmentConfigService;

            return {
                testSuite: {
                    getSuite: async (id: string) => {
                        const suite = suitesByWorkspace.get(workspaceFolder);
                        if (suite?.id === id) return suite;
                        return undefined;
                    },
                    dispose: () => {},
                },
                collection: {
                    getCollection: (id: string) => collections.get(id),
                    findRequest: (collectionId: string, requestId: string) =>
                        collections.get(collectionId)?.findRequest(collectionId, requestId),
                    dispose: () => {},
                },
                environmentConfig,
                scriptExecutor: new ScriptExecutor(),
                httpRequest: fakeHttp,
                requestPreparer: {
                    prepareRequest: async (
                        request: CollectionRequest,
                        _environment: string,
                        _resolvedEnv: unknown,
                        variables: Record<string, unknown>
                    ) => {
                        capturedVariables.push({ ...variables });
                        return {
                            url: request.url,
                            method: request.method,
                            headers: {},
                            body: { type: 'none', content: null },
                            params: {},
                            query: {},
                        };
                    },
                },
                config: new ConfigService(workspaceFolder),
                console: { dispose: () => {} },
                persistentCookieJar: {
                    setCookiesFromResponse: async () => {},
                    getCookieHeader: async () => undefined,
                },
                collectionRequestExecutorFactory: {
                    create: (opts: any) => new CollectionRequestExecutor(
                        fakeHttp,
                        new ScriptExecutor(),
                        environmentConfig,
                        {
                            prepareRequest: async (
                                request: ExecutionRequest,
                                _environment: string,
                                _resolvedEnv: ResolvedEnvironment,
                                variables: Record<string, string>
                            ) => {
                                capturedVariables.push({ ...variables });
                                return {
                                    url: request.url,
                                    method: request.method,
                                    headers: {},
                                    body: { type: 'none', content: null },
                                    params: {},
                                    query: {},
                                };
                            },
                        },
                        opts.environment,
                        opts.cookieJar,
                        opts.collectionScripts,
                        opts.folderScriptsChain,
                        opts.onConsoleOutput,
                        opts.collectionName,
                        opts.collectionAuth,
                        opts.iteration,
                        opts.iterationCount,
                        undefined,
                        undefined
                    ),
                },
                dispose: () => {},
            };
        });
    });

    function makeCollection(requests: CollectionRequest[]): FakeCollection {
        const collection: FakeCollection = {
            id: 'col-1',
            name: 'Collection One',
            items: requests.map((request) => ({ type: 'request', ...request })),
            findRequest: (_collectionId: string, requestId: string) =>
                requests.find((request) => request.id === requestId),
        };
        return collection;
    }

    function seed(workspace: string, suite: any, requests: CollectionRequest[]): void {
        suitesByWorkspace.set(workspace, suite);
        const collections = new Map<string, FakeCollection>();
        collections.set('col-1', makeCollection(requests));
        collectionsByWorkspace.set(workspace, collections);
    }

    // Composite plans reference suites by ref, so the referenced files must
    // exist on disk for plan validation and execution.
    function writeSuiteToDisk(workspace: string, suite: any): void {
        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const suiteDir = suite.folderPath
            ? path.join(suitesDir, ...String(suite.folderPath).split('/'), suite.id)
            : path.join(suitesDir, suite.id);
        fs.mkdirSync(suiteDir, { recursive: true });
        fs.writeFileSync(path.join(suiteDir, 'suite.json'), JSON.stringify(suite, null, 2));
    }

    it('reports lifecycle events and applies data rows per iteration', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const request = createRequest({
            id: 'A',
            name: 'A',
            url: 'http://example.test/a',
            scripts: {
                preRequest: `console.log('row', pm.iterationData.get('user'));`,
            },
        });
        const suite = createSuite({
            nodes: [requestNode({ requestId: 'A', name: 'A', method: 'GET' })],
            config: {
                iterations: 2,
                delayBetweenRequests: 0,
                stopOnError: false,
                readFromSharedSession: false,
                writeToSharedSession: false,
            },
        });
        seed(workspace, suite, [request]);

        const events: string[] = [];
        const observer: ISuiteRunObserver = {
            onRunStart: (info) => events.push(`start:${info.totalRequests}:${info.iterations}`),
            onRequestResult: (info) => events.push(`result:${info.result.name}:${info.iteration}:${info.completedCount}`),
            onProgress: (progress) => events.push(`progress:${progress.current}/${progress.total}`),
            onRunFinish: (info) => events.push(`finish:${info.status}:${info.summary.passed}/${info.summary.failed}`),
        };

        const output = await runSuite({
            workspaceFolder: workspace,
            suiteId: suite.id,
            dataRows: [{ user: 'alice' }, { user: 'bob' }],
            observer,
            onConsoleOutput: (outputLines, source) => {
                consoleBatches.push({ output: outputLines, phase: source.phase });
            },
        }) as any;

        expect(output.summary.allPassed).toBe(true);
        expect(output.summary.total).toBe(2);
        expect(executedUrls).toEqual(['http://example.test/a', 'http://example.test/a']);
        expect(capturedVariables.map((vars) => vars.user)).toEqual(['alice', 'bob']);
        expect(consoleBatches.map((batch) => batch.output.join(' '))).toEqual(['[log] row alice', '[log] row bob']);
        expect(events[0]).toBe('start:2:2');
        expect(events).toContain('result:A:1:1');
        expect(events).toContain('result:A:2:2');
        expect(events).toContain('finish:completed:2/0');
        expect(events.filter((event) => event.startsWith('progress:'))).toHaveLength(2);
    });

    it('honors pm.setNextRequest by jumping to the first matching sibling', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const requests = [
            createRequest({
                id: 'A',
                name: 'A',
                url: 'http://example.test/a',
                scripts: { postResponse: `pm.setNextRequest('C');` },
            }),
            createRequest({ id: 'B', name: 'B', url: 'http://example.test/b' }),
            createRequest({ id: 'C', name: 'C', url: 'http://example.test/c' }),
        ];
        const suite = createSuite({
            nodes: [
                requestNode({ requestId: 'A', name: 'A', method: 'GET' }),
                requestNode({ requestId: 'B', name: 'B', method: 'GET' }),
                requestNode({ requestId: 'C', name: 'C', method: 'GET' }),
            ],
        });
        seed(workspace, suite, requests);

        const executedNames: string[] = [];
        const observer: ISuiteRunObserver = {
            onRequestResult: (info) => executedNames.push(info.result.name),
        };

        const output = await runSuite({
            workspaceFolder: workspace,
            suiteId: suite.id,
            observer,
        }) as any;

        expect(executedUrls).toEqual(['http://example.test/a', 'http://example.test/c']);
        expect(executedNames).toEqual(['A', 'C']);
        expect(output.summary.total).toBe(2);
    });

    it('stops the run when pm.setNextRequest(null) is used', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const requests = [
            createRequest({
                id: 'A',
                name: 'A',
                url: 'http://example.test/a',
                scripts: { postResponse: `pm.setNextRequest(null);` },
            }),
            createRequest({ id: 'B', name: 'B', url: 'http://example.test/b' }),
        ];
        const suite = createSuite({
            nodes: [
                requestNode({ requestId: 'A', name: 'A', method: 'GET' }),
                requestNode({ requestId: 'B', name: 'B', method: 'GET' }),
            ],
        });
        seed(workspace, suite, requests);

        await runSuite({ workspaceFolder: workspace, suiteId: suite.id });

        expect(executedUrls).toEqual(['http://example.test/a']);
    });

    it('stops and reports an unresolved pm.setNextRequest target', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const requests = [
            createRequest({
                id: 'A',
                name: 'A',
                url: 'http://example.test/a',
                scripts: { postResponse: `pm.setNextRequest('missing');` },
            }),
            createRequest({ id: 'B', name: 'B', url: 'http://example.test/b' }),
        ];
        const suite = createSuite({
            nodes: [
                requestNode({ requestId: 'A', name: 'A', method: 'GET' }),
                requestNode({ requestId: 'B', name: 'B', method: 'GET' }),
            ],
        });
        seed(workspace, suite, requests);

        const warnings: string[] = [];
        await runSuite({
            workspaceFolder: workspace,
            suiteId: suite.id,
            observer: { onLog: (level, message) => { if (level === 'warn') warnings.push(message); } },
        });

        expect(executedUrls).toEqual(['http://example.test/a']);
        expect(warnings.some((message) => message.includes('"missing"'))).toBe(true);
    });

    it('propagates a nested jump to a later top-level request', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const requests = [
            createRequest({
                id: 'A',
                name: 'A',
                url: 'http://example.test/a',
                scripts: { postResponse: `pm.setNextRequest('C');` },
            }),
            createRequest({ id: 'B', name: 'B', url: 'http://example.test/b' }),
            createRequest({ id: 'C', name: 'C', url: 'http://example.test/c' }),
        ];
        const suite = createSuite({
            nodes: [
                {
                    type: 'block',
                    name: 'Block',
                    nodes: [
                        requestNode({ requestId: 'A', name: 'A', method: 'GET' }),
                        requestNode({ requestId: 'B', name: 'B', method: 'GET' }),
                    ],
                },
                requestNode({ requestId: 'C', name: 'C', method: 'GET' }),
            ],
        });
        seed(workspace, suite, requests);

        await runSuite({ workspaceFolder: workspace, suiteId: suite.id });

        expect(executedUrls).toEqual(['http://example.test/a', 'http://example.test/c']);
    });

    it('aborts the run when the injected signal is aborted', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const requests = [
            createRequest({ id: 'A', name: 'A', url: 'http://example.test/a' }),
            createRequest({ id: 'B', name: 'B', url: 'http://example.test/b' }),
        ];
        const suite = createSuite({
            nodes: [
                requestNode({ requestId: 'A', name: 'A', method: 'GET' }),
                requestNode({ requestId: 'B', name: 'B', method: 'GET' }),
            ],
        });
        seed(workspace, suite, requests);

        const controller = new AbortController();
        let finishStatus: string | undefined;
        const observer: ISuiteRunObserver = {
            onRunFinish: (info) => { finishStatus = info.status; },
        };

        fakeHttp.execute = async (options: any) => {
            executedUrls.push(options.url);
            controller.abort();
            return { status: 200, statusText: 'OK', headers: {}, body: '{}', time: 1, cookies: [] };
        };

        await runSuite({
            workspaceFolder: workspace,
            suiteId: suite.id,
            abortSignal: controller.signal,
            observer,
        });

        expect(executedUrls).toHaveLength(1);
        expect(finishStatus).toBe('aborted');
    });

    it('uses an injected suite request resolver instead of the live collection', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const container = (createNodeContainer as any)(workspace);
        const collectionRequest = createRequest({ id: 'A', name: 'Live A', url: 'http://live.test/a' });
        const embeddedRequest = createRequest({ id: 'A', name: 'Embedded A', url: 'http://embedded.test/a' });

        const suite = createSuite({
            nodes: [requestNode({ requestId: 'A', name: 'Embedded A', method: 'GET' })],
        });

        const executor = new SuiteExecutor(container, undefined, {
            resolveRequestEntry: () => ({
                request: embeddedRequest,
                collectionScripts: undefined,
                collectionAuth: undefined,
                folderScriptsChain: [],
                folderAuthChain: [],
                resolvedCollectionName: 'Embedded Collection',
            }),
        });

        await executor.execute(suite, {}, 'suite');

        expect(executedUrls).toEqual(['http://embedded.test/a']);
        expect(collectionRequest.url).toBe('http://live.test/a');
    });

    it('uses embedded request copies in composite runs without a resolver', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const collectionRequest = createRequest({ id: 'A', name: 'Live A', url: 'http://live.test/a' });
        const suite = createSuite({
            id: 'suite-embedded',
            nodes: [requestNode({ slug: 'a', requestId: 'A', name: 'A', method: 'GET' })],
        });
        seed(workspace, suite, [collectionRequest]);
        writeSuiteToDisk(workspace, suite);

        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const requestDir = path.join(suitesDir, suite.id, 'a');
        fs.mkdirSync(path.join(requestDir, 'scripts'), { recursive: true });
        fs.writeFileSync(
            path.join(requestDir, 'request.json'),
            JSON.stringify({ id: 'A', name: 'A', method: 'GET', url: 'http://embedded.test/a' })
        );
        fs.writeFileSync(
            path.join(requestDir, 'scripts', 'pre-request.js'),
            `pm.variables.set('embedded', 'yes');`
        );

        const composite = buildCompositeSuite([suite], 'Composite', suitesDir);
        const container = (createNodeContainer as any)(workspace);
        await new SuiteExecutor(container).execute(composite, {}, 'suite');

        expect(executedUrls).toEqual(['http://embedded.test/a']);
        expect(capturedVariables.at(-1)?.embedded).toBe('yes');
        expect(collectionRequest.url).toBe('http://live.test/a');
    });

    it('brackets a standalone suite run with its folder hook chain', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const sanityDir = path.join(suitesDir, 'sanity');
        fs.mkdirSync(sanityDir, { recursive: true });
        const hookSuite = (name: '_setup' | '_teardown', requestId: string, requestName: string) => ({
            id: name,
            name,
            nodes: [requestNode({ requestId, name: requestName, method: 'GET' })],
        });
        fs.writeFileSync(
            path.join(sanityDir, '_setup.suite.json'),
            JSON.stringify(hookSuite('_setup', 'S', 'Setup'))
        );
        fs.writeFileSync(
            path.join(sanityDir, '_teardown.suite.json'),
            JSON.stringify(hookSuite('_teardown', 'T', 'Teardown'))
        );

        const suite = createSuite({
            id: 'sanity-primary',
            name: 'Primary',
            folderPath: 'sanity',
            nodes: [requestNode({ requestId: 'P', name: 'Primary', method: 'GET' })],
        });
        seed(workspace, suite, [
            createRequest({ id: 'S', name: 'Setup', url: 'http://example.test/setup' }),
            createRequest({ id: 'P', name: 'Primary', url: 'http://example.test/primary' }),
            createRequest({ id: 'T', name: 'Teardown', url: 'http://example.test/teardown' }),
        ]);

        const executedNames: string[] = [];
        const observer: ISuiteRunObserver = {
            onRequestResult: (info) => executedNames.push(info.result.name),
            onProgress: () => {},
        };

        await runSuite({ workspaceFolder: workspace, suiteId: suite.id, observer });

        expect(executedUrls).toEqual([
            'http://example.test/setup',
            'http://example.test/primary',
            'http://example.test/teardown',
        ]);
        expect(executedNames).toEqual(['Setup', 'Primary', 'Teardown']);
    });

    it('does not bracket a hook suite run with its own folder hooks', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const sanityDir = path.join(suitesDir, 'sanity');
        fs.mkdirSync(sanityDir, { recursive: true });
        fs.writeFileSync(
            path.join(sanityDir, '_setup.suite.json'),
            JSON.stringify({ id: '_setup', name: '_setup', nodes: [requestNode({ requestId: 'S', name: 'Setup', method: 'GET' })] })
        );

        const hookSuite = createSuite({
            id: '_setup',
            name: '_setup',
            folderPath: 'sanity',
            nodes: [requestNode({ requestId: 'H', name: 'Hook body', method: 'GET' })],
        });
        seed(workspace, hookSuite, [
            createRequest({ id: 'S', name: 'Setup', url: 'http://example.test/setup' }),
            createRequest({ id: 'H', name: 'Hook body', url: 'http://example.test/hook' }),
        ]);
        writeSuiteToDisk(workspace, hookSuite);

        await runSuite({ workspaceFolder: workspace, suiteId: hookSuite.id });

        expect(executedUrls).toEqual(['http://example.test/hook']);
    });

    it('runs folder hooks once per run, not once per iteration', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const sanityDir = path.join(suitesDir, 'sanity');
        fs.mkdirSync(sanityDir, { recursive: true });
        fs.writeFileSync(
            path.join(sanityDir, '_setup.suite.json'),
            JSON.stringify({ id: '_setup', name: '_setup', nodes: [requestNode({ requestId: 'S', name: 'Setup', method: 'GET' })] })
        );
        fs.writeFileSync(
            path.join(sanityDir, '_teardown.suite.json'),
            JSON.stringify({ id: '_teardown', name: '_teardown', nodes: [requestNode({ requestId: 'T', name: 'Teardown', method: 'GET' })] })
        );

        const suite = createSuite({
            id: 'sanity-primary',
            name: 'Primary',
            folderPath: 'sanity',
            nodes: [requestNode({ requestId: 'P', name: 'Primary', method: 'GET' })],
        });
        seed(workspace, suite, [
            createRequest({ id: 'S', name: 'Setup', url: 'http://example.test/setup' }),
            createRequest({ id: 'P', name: 'Primary', url: 'http://example.test/primary' }),
            createRequest({ id: 'T', name: 'Teardown', url: 'http://example.test/teardown' }),
        ]);

        await runSuite({ workspaceFolder: workspace, suiteId: suite.id, iterations: 2 });

        expect(executedUrls).toEqual([
            'http://example.test/setup',
            'http://example.test/primary',
            'http://example.test/primary',
            'http://example.test/teardown',
        ]);
    });

    it('runs teardown hooks when the suite throws', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const sanityDir = path.join(suitesDir, 'sanity');
        fs.mkdirSync(sanityDir, { recursive: true });
        fs.writeFileSync(
            path.join(sanityDir, '_setup.suite.json'),
            JSON.stringify({ id: '_setup', name: '_setup', nodes: [requestNode({ requestId: 'S', name: 'Setup', method: 'GET' })] })
        );
        fs.writeFileSync(
            path.join(sanityDir, '_teardown.suite.json'),
            JSON.stringify({ id: '_teardown', name: '_teardown', nodes: [requestNode({ requestId: 'T', name: 'Teardown', method: 'GET' })] })
        );

        const suite = createSuite({
            id: 'sanity-primary',
            name: 'Primary',
            folderPath: 'sanity',
            nodes: [
                { type: 'script', name: 'Broken', phase: 'pre', script: `throw new Error('boom')` },
                requestNode({ requestId: 'P', name: 'Primary', method: 'GET' }),
            ],
        });
        seed(workspace, suite, [
            createRequest({ id: 'S', name: 'Setup', url: 'http://example.test/setup' }),
            createRequest({ id: 'P', name: 'Primary', url: 'http://example.test/primary' }),
            createRequest({ id: 'T', name: 'Teardown', url: 'http://example.test/teardown' }),
        ]);

        await expect(runSuite({ workspaceFolder: workspace, suiteId: suite.id })).rejects.toThrow('boom');

        expect(executedUrls).toEqual([
            'http://example.test/setup',
            'http://example.test/teardown',
        ]);
    });

    it('brackets each folder group of a composite run exactly once', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const writeHook = (folder: string, name: '_setup' | '_teardown', requestId: string) => {
            const dir = path.join(suitesDir, ...folder.split('/'));
            fs.mkdirSync(dir, { recursive: true });
            fs.writeFileSync(
                path.join(dir, `${name}.suite.json`),
                JSON.stringify({ id: name, name, nodes: [requestNode({ requestId, name, method: 'GET' })] })
            );
        };
        writeHook('sanity', '_setup', 'S');
        writeHook('sanity', '_teardown', 'T');
        writeHook('sanity/pc', '_setup', 'PS');
        writeHook('sanity/pc', '_teardown', 'PT');

        const menuSuite = createSuite({
            id: 'menu-suite',
            name: 'Menu suite',
            folderPath: 'sanity/pc',
            nodes: [requestNode({ requestId: 'M', name: 'Menu', method: 'GET' })],
        });
        const recordingSuite = createSuite({
            id: 'recording-suite',
            name: 'Recording suite',
            folderPath: 'sanity/recording',
            nodes: [requestNode({ requestId: 'R', name: 'Recording', method: 'GET' })],
        });
        seed(workspace, menuSuite, [
            createRequest({ id: 'S', name: 'Setup', url: 'http://example.test/setup' }),
            createRequest({ id: 'PS', name: 'PC setup', url: 'http://example.test/pc-setup' }),
            createRequest({ id: 'M', name: 'Menu', url: 'http://example.test/menu' }),
            createRequest({ id: 'PT', name: 'PC teardown', url: 'http://example.test/pc-teardown' }),
            createRequest({ id: 'R', name: 'Recording', url: 'http://example.test/recording' }),
            createRequest({ id: 'T', name: 'Teardown', url: 'http://example.test/teardown' }),
        ]);
        writeSuiteToDisk(workspace, menuSuite);
        writeSuiteToDisk(workspace, recordingSuite);

        const composite = buildCompositeSuite([menuSuite, recordingSuite], 'Composite', suitesDir);
        // Hooks are the runner's job — the plan must not contain them.
        expect((composite.nodes as any[]).some((node) => node.hook === true)).toBe(false);

        const container = (createNodeContainer as any)(workspace);
        await new SuiteExecutor(container).execute(composite, {}, 'suite');

        expect(executedUrls).toEqual([
            'http://example.test/setup',
            'http://example.test/pc-setup',
            'http://example.test/menu',
            'http://example.test/pc-teardown',
            'http://example.test/recording',
            'http://example.test/teardown',
        ]);
    });

    it('evaluates node conditions with the environment variable fallback', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const suite = createSuite({
            id: 'condition-suite',
            nodes: [requestNode(
                { requestId: 'A', name: 'A', method: 'GET' },
                { condition: `pm.variables.get('loggedIn') === 'true'` }
            )],
        });
        // Seed before creating the container: its collection handle is bound at creation.
        seed(workspace, suite, [createRequest({ id: 'A', name: 'A', url: 'http://example.test/a' })]);

        const container = (createNodeContainer as any)(workspace);
        container.environmentConfig.setEnvironmentVariable('loggedIn', 'true', 'dev');

        await new SuiteExecutor(container).execute(suite, {}, 'suite');

        expect(executedUrls).toEqual(['http://example.test/a']);
    });

    it('isolates a syntax error in one composite suite and continues with the next', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-observer-'));
        workspaces.push(workspace);

        const collectionRequest = createRequest({ id: 'A', name: 'Live A', url: 'http://live.test/a' });
        const badSuite = createSuite({
            id: 'suite-bad',
            name: 'Suite Bad',
            nodes: [
                {
                    type: 'script',
                    name: 'Broken pre-request',
                    phase: 'pre',
                    script: `pm.test('broken', () => {`,
                },
            ],
        });
        const goodSuite = createSuite({
            id: 'suite-good',
            name: 'Suite Good',
            nodes: [requestNode({ slug: 'a', requestId: 'A', name: 'A', method: 'GET' })],
        });
        seed(workspace, goodSuite, [collectionRequest]);
        writeSuiteToDisk(workspace, badSuite);
        writeSuiteToDisk(workspace, goodSuite);

        const suitesDir = new ConfigService(workspace).getSuitesPath();
        const requestDir = path.join(suitesDir, goodSuite.id, 'a');
        fs.mkdirSync(requestDir, { recursive: true });
        fs.writeFileSync(
            path.join(requestDir, 'request.json'),
            JSON.stringify({ id: 'A', name: 'A', method: 'GET', url: 'http://embedded.test/after-error' })
        );

        const composite = buildCompositeSuite([badSuite, goodSuite], 'Composite', suitesDir);
        const container = (createNodeContainer as any)(workspace);
        const output = await new SuiteExecutor(container).execute(composite, {}, 'suite') as {
            summary: { failed: number; allPassed: boolean; suiteErrors?: number };
            suiteErrors?: Array<{ suite: string; error: string }>;
        };

        expect(executedUrls).toEqual(['http://embedded.test/after-error']);
        expect(output.summary.failed).toBe(1);
        expect(output.summary.allPassed).toBe(false);
        expect(output.summary.suiteErrors).toBe(1);
        expect(output.suiteErrors?.[0]).toMatchObject({ suite: 'Suite Bad' });
        expect(output.suiteErrors?.[0].error).toContain('Broken pre-request');

        // The run-level stopOnError flag still aborts the composite.
        executedUrls = [];
        await expect(
            new SuiteExecutor(container).execute(composite, { stopOnError: true }, 'suite')
        ).rejects.toThrow(/Broken pre-request/);
        expect(executedUrls).toEqual([]);
    });
});
