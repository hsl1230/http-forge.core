import { describe, expect, it, vi } from 'vitest';
import { VariableResolver } from '../infrastructure/environment/variable-interpolator';
import { CollectionRequestExecutor } from '../infrastructure/execution/collection-request-executor';
import { RequestPreparer } from '../infrastructure/execution/request-preparer';
import type { IHttpRequestService } from '../infrastructure/http/interfaces';
import { RequestPreprocessor } from '../infrastructure/http/request-preprocessor';
import { ScriptExecutor } from '../infrastructure/script/script-executor';
import type { IEnvironmentConfigService } from '../types/environment-config';
import type { HttpRequestOptions } from '../types/types';

function createHarness(options: {
    environmentVariables?: Record<string, string>;
    globals?: Record<string, string>;
} = {}) {
    const environmentVariables = options.environmentVariables ?? {};
    const globals = options.globals ?? {};
    let sent: HttpRequestOptions | undefined;

    const buildResolver = (extraVariables: Record<string, string> = {}) =>
        new VariableResolver({
            globals,
            collectionVariables: {},
            environmentVariables,
            variables: extraVariables,
        });

    const envConfigService = {
        getResolvedEnvironment: () => ({
            name: 'dev',
            headers: {},
            variables: environmentVariables,
        }),
        getGlobalVariables: () => globals,
        getGlobalVariableLocals: () => ({}),
        setEnvironmentVariable: vi.fn(),
        deleteEnvironmentVariable: vi.fn(),
        clearEnvironmentVariables: vi.fn(),
        setGlobalVariable: vi.fn(),
        deleteGlobalVariable: vi.fn(),
        clearGlobalVariables: vi.fn(),
        resolveVariables: (text: string) => buildResolver().resolveString(text, true),
        resolveVariablesWithExtra: (text: string, extra: Record<string, string>) =>
            buildResolver(extra).resolveString(text, true),
        resolveVariablesInObject: <T extends Record<string, unknown>>(obj: T) =>
            buildResolver().resolveObject(obj, true) as T,
        resolveVariablesInObjectWithExtra: <T extends Record<string, unknown>>(
            obj: T,
            extra: Record<string, string>
        ) => buildResolver(extra).resolveObject(obj, true) as T,
    } as unknown as IEnvironmentConfigService;

    const httpService = {
        buildUrl: (url: string) => url,
        execute: vi.fn(async (requestOptions: HttpRequestOptions) => {
            sent = requestOptions;
            return {
                status: 200,
                statusText: 'OK',
                headers: {},
                body: '{}',
                time: 1,
                cookies: [],
            };
        }),
    } as unknown as IHttpRequestService;

    const requestPreparer = new RequestPreparer(
        envConfigService,
        httpService,
        new RequestPreprocessor()
    );
    const executor = new CollectionRequestExecutor(
        httpService,
        new ScriptExecutor(),
        envConfigService,
        requestPreparer,
        'dev'
    );

    return { executor, getSent: () => sent };
}

describe('CollectionRequestExecutor collection variable resolution', () => {
    it('resolves collection variables in URL, headers, and body without pre-request scripts', async () => {
        const { executor, getSent } = createHarness();
        executor.setCollectionVariables({
            mcpBaseUrl: 'http://127.0.0.1:3100',
            mcpUrl: '{{mcpBaseUrl}}/mcp',
        });

        const result = await executor.execute({
            id: 'mcp_protocol_health',
            name: 'health',
            method: 'GET',
            url: '{{mcpBaseUrl}}/health',
            headers: { 'X-Mcp': '{{mcpUrl}}' },
            body: { type: 'raw', format: 'json', content: '{"url":"{{mcpUrl}}"}' },
        }, {});

        expect(result.passed).toBe(true);
        expect(getSent()?.url).toBe('http://127.0.0.1:3100/health');
        expect(getSent()?.headers?.['X-MCP']).toBe('http://127.0.0.1:3100/mcp');
        expect(getSent()?.body).toEqual({ url: 'http://127.0.0.1:3100/mcp' });
    });

    it('keeps environment above collection variables and local variables above both', async () => {
        const { executor, getSent } = createHarness({
            environmentVariables: { shared: 'from-env', override: 'from-env' },
        });
        executor.setCollectionVariables({
            shared: 'from-collection',
            collectionOnly: 'collection',
        });

        await executor.execute({
            id: 'precedence',
            name: 'precedence',
            method: 'GET',
            url: 'http://api.example.test/{{shared}}/{{collectionOnly}}/{{override}}',
        }, { override: 'from-local' });

        expect(getSent()?.url).toBe('http://api.example.test/from-env/collection/from-local');
    });

    it('uses collection variables written by a pre-request script', async () => {
        const { executor, getSent } = createHarness();
        executor.setCollectionVariables({ baseUrl: 'http://old.example.test' });

        await executor.execute({
            id: 'scripted',
            name: 'scripted',
            method: 'GET',
            url: '{{baseUrl}}/users',
            scripts: {
                preRequest: "pm.collectionVariables.set('baseUrl', 'http://new.example.test');",
            },
        }, {});

        expect(getSent()?.url).toBe('http://new.example.test/users');
    });
});
