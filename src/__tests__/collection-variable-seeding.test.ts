import { describe, expect, it, vi } from 'vitest';
import { ScriptExecutor } from '../infrastructure/script/script-executor';
import { runRequest } from '../runtime/direct-execution';
import { SuiteRequestRunner } from '../runtime/suite-request-runner';
import { SuiteScriptRunner } from '../runtime/suite-script-runner';
import { SuiteRunState } from '../runtime/suite-run-state';

function executedResult(url: string) {
    return {
        requestId: 'req-1',
        name: 'Request',
        executedRequest: {
            url,
            method: 'GET',
            headers: {},
            body: { type: 'none', content: null },
            params: {},
            query: {},
        },
        response: {
            status: 200,
            statusText: 'OK',
            headers: {},
            body: 'ok',
            time: 1,
            cookies: [],
        },
        duration: 1,
        timestamp: 1,
        passed: true,
        assertions: [],
    };
}

describe('collection variable seeding across execution entry points', () => {
    it('seeds collection file and local values in runRequest', async () => {
        const seeded: Record<string, string>[] = [];
        const request = {
            id: 'req-1',
            type: 'request',
            name: 'Request',
            method: 'GET',
            url: '{{baseUrl}}/{{shared}}/{{token}}',
        };
        const collection = {
            id: 'col-1',
            name: 'Collection',
            variables: { baseUrl: 'http://col.example', shared: 'from-file' },
            items: [request],
        };
        const collectionService = {
            getCollection: (id: string) => (id === 'col-1' ? collection : undefined),
            findRequest: () => undefined,
            getCollectionVariables: (id: string) =>
                id === 'col-1' ? { baseUrl: 'http://col.example', shared: 'from-file' } : {},
            getCollectionVariableLocals: (id: string) =>
                id === 'col-1' ? { shared: 'from-local', token: 'abc' } : {},
        };
        const container = {
            scriptExecutor: { beginRun: vi.fn(), endRun: vi.fn() },
            collection: collectionService,
            environmentConfig: { getSelectedEnvironment: () => 'dev' },
            collectionRequestExecutorFactory: {
                create: () => ({
                    setCollectionVariables: (vars: Record<string, string>) => seeded.push(vars),
                    setIterationData: vi.fn(),
                    execute: async (execReq: any) => executedResult(`${execReq.url}`),
                }),
            },
        };

        await runRequest({
            workspaceFolder: '/tmp/unused',
            collectionId: 'col-1',
            requestId: 'req-1',
            container: container as any,
        });

        expect(seeded).toEqual([
            {
                baseUrl: 'http://col.example',
                shared: 'from-local',
                token: 'abc',
            },
        ]);
    });

    it('seeds collection file and local values in SuiteRequestRunner', async () => {
        const seeded: Record<string, string>[] = [];
        const executor = {
            setCollectionVariables: (vars: Record<string, string>) => seeded.push(vars),
            setIterationData: vi.fn(),
            execute: async () => executedResult('http://col.example/req'),
        };
        const container = {
            collection: {
                getCollection: () => undefined,
                getCollectionVariables: (id: string) =>
                    id === 'col-1' ? { baseUrl: 'http://col.example', shared: 'from-file' } : {},
                getCollectionVariableLocals: (id: string) =>
                    id === 'col-1' ? { shared: 'from-local' } : {},
            },
            collectionRequestExecutorFactory: { create: () => executor },
            webSocketClient: undefined,
            socketIoClient: undefined,
        };
        const state = new SuiteRunState({});
        const runner = new SuiteRequestRunner({
            container: container as any,
            env: 'dev',
            iterations: 1,
            cookieJar: {} as any,
            state,
            requestResolver: {
                resolveRequestEntry: () => ({
                    request: {
                        id: 'req-1',
                        name: 'Request',
                        method: 'GET',
                        url: '{{baseUrl}}',
                    },
                    folderScriptsChain: [],
                    folderAuthChain: [],
                }),
            },
            args: {},
            include: [],
            delayMs: 0,
            stopOnError: false,
            abortCtrl: new AbortController(),
            getIterationRow: () => ({}),
            resultStorage: { saveResult: async () => ({}) } as any,
            getEstimatedTotalRequests: () => 1,
            counters: {
                passed: 0,
                warned: 0,
                failed: 0,
                skipped: 0,
                perRequestResults: [],
                failedResults: [],
                noAssertionNames: new Set<string>(),
            },
            onConsoleOutput: undefined,
        });

        await runner.execute(1, {
            collectionId: 'col-1',
            collectionName: 'Collection',
            requestId: 'req-1',
            name: 'Request',
            method: 'GET',
            folderPath: '',
            enabled: true,
        });

        expect(seeded).toEqual([
            {
                baseUrl: 'http://col.example',
                shared: 'from-local',
            },
        ]);
        expect(state.lastCollectionId).toBe('col-1');
    });

    it('exposes collection variables (file plus locals) to suite script nodes', async () => {
        const container = {
            environmentConfig: {
                getResolvedEnvironment: () => ({ name: 'dev', headers: {}, variables: { envVar: 'env' } }),
                getGlobalVariables: () => ({}),
                setEnvironmentVariable: vi.fn(),
                deleteEnvironmentVariable: vi.fn(),
                clearEnvironmentVariables: vi.fn(),
                setGlobalVariable: vi.fn(),
                deleteGlobalVariable: vi.fn(),
                clearGlobalVariables: vi.fn(),
            },
            collection: {
                getCollectionVariables: () => ({ baseUrl: 'http://base', shared: 'from-file' }),
                getCollectionVariableLocals: () => ({ shared: 'from-local', token: 'abc' }),
            },
            scriptExecutor: new ScriptExecutor(),
        };
        const state = new SuiteRunState();
        const runner = new SuiteScriptRunner({
            container: container as any,
            suite: {
                name: 'Suite',
                nodes: [{ type: 'request', request: { collectionId: 'col-1' } }],
            },
            env: 'dev',
            iterations: 1,
            state,
            getIterationRow: () => ({}),
        });

        await runner.run(
            "pm.variables.set('seen', `${pm.collectionVariables.get('baseUrl')}|${pm.collectionVariables.get('shared')}|${pm.collectionVariables.get('token')}`);",
            { type: 'script' },
            1,
            'pre'
        );

        expect(state.vars.seen).toBe('http://base|from-local|abc');
    });
});
