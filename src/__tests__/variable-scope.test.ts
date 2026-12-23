import { describe, expect, it } from 'vitest';
import { EnvironmentConfigService } from '../infrastructure/environment/environment-config-service';
import { createScopedResolver, createVariableScope, VariableScope } from '../infrastructure/environment/variable-scope';
import { RequestPreparer } from '../infrastructure/execution/request-preparer';
import type { IHttpRequestService } from '../infrastructure/http/interfaces';
import { RequestPreprocessor } from '../infrastructure/http/request-preprocessor';
import type { IEnvironmentConfigService } from '../types/environment-config';

function createEnvService(): EnvironmentConfigService {
    const workspaceStore: any = {
        get: (_key: string, def?: unknown) => def,
        update: () => Promise.resolve()
    };
    const configService: any = {
        getEnvironmentsPath: () => '/tmp/http-forge-scope-test-envs',
        getHistoryPath: () => '/tmp/http-forge-scope-test-history'
    };
    const svc = new EnvironmentConfigService('/tmp/http-forge-scope-test', workspaceStore, configService);
    (svc as any).sharedConfig = {
        globalVariables: {},
        defaultHeaders: {},
        environments: {
            dev: { variables: { shared: 'from-env' } }
        }
    };
    (svc as any).localConfig = { credentials: {}, variables: {} };
    return svc;
}

describe('shared variable scope precedence', () => {
    it('applies globals < collection < environment < runtimeGlobals < iterationData < local', () => {
        const layers: Array<[Partial<VariableScope>, string]> = [
            [{ globals: { key: 'globals' } }, 'globals'],
            [{ globals: { key: 'globals' }, collection: { key: 'collection' } }, 'collection'],
            [{ globals: { key: 'globals' }, collection: { key: 'collection' }, environment: { key: 'environment' } }, 'environment'],
            [{ globals: { key: 'globals' }, collection: { key: 'collection' }, environment: { key: 'environment' }, runtimeGlobals: { key: 'runtimeGlobals' } }, 'runtimeGlobals'],
            [{ globals: { key: 'globals' }, collection: { key: 'collection' }, environment: { key: 'environment' }, runtimeGlobals: { key: 'runtimeGlobals' }, iterationData: { key: 'iterationData' } }, 'iterationData'],
            [{ globals: { key: 'globals' }, collection: { key: 'collection' }, environment: { key: 'environment' }, runtimeGlobals: { key: 'runtimeGlobals' }, iterationData: { key: 'iterationData' }, local: { key: 'local' } }, 'local'],
        ];

        for (const [scope, expected] of layers) {
            expect(createScopedResolver(scope).resolveString('{{key}}')).toBe(expected);
        }

        expect(createScopedResolver({
            globals: { nested: '{{key}}' },
            collection: { key: 'collection' },
            runtimeGlobals: { key: 'runtimeGlobals' },
        }).resolveString('value={{nested}}')).toBe('value=runtimeGlobals');
    });

    it('builds a scope from an environment service using the same cascade', () => {
        const service = createEnvService();
        service.setGlobalVariable('shared', 'runtime-global');
        const scope = createVariableScope(service, {
            environment: service.getResolvedEnvironment('dev')?.variables ?? {},
            collectionVariables: { shared: 'from-collection', collectionOnly: 'collection' },
            iterationData: { row: '1' },
            localVariables: { localOnly: 'local' },
        });

        const resolved = createScopedResolver(scope)
            .resolveString('{{shared}}|{{collectionOnly}}|{{row}}|{{localOnly}}');

        expect(resolved).toBe('runtime-global|collection|1|local');
    });

    it('keeps legacy resolveVariablesWithExtra ordering with runtime globals and extras', () => {
        const service = createEnvService();
        service.setGlobalVariable('shared', 'runtime-global');

        expect(service.resolveVariables('{{shared}}', 'dev')).toBe('runtime-global');
        expect(service.resolveVariablesWithExtra('{{shared}}', { shared: 'extra' }, 'dev')).toBe('extra');
        expect(service.resolveVariablesInObjectWithExtra(
            { value: '{{shared}}' },
            { shared: 'extra' },
            'dev'
        )).toEqual({ value: 'extra' });
    });

    it('routes RequestPreparer through a provided scope instead of legacy service methods', async () => {
        const env = { name: 'dev', headers: {}, variables: { shared: 'from-env' } };
        const envConfigService = {
            getResolvedEnvironment: () => env,
            getGlobalVariables: () => ({ shared: 'from-global' }),
            getGlobalVariableLocals: () => ({ shared: 'from-runtime-global' }),
            resolveVariables: () => { throw new Error('legacy resolveVariables should not be called'); },
            resolveVariablesWithExtra: () => { throw new Error('legacy resolveVariablesWithExtra should not be called'); },
            resolveVariablesInObject: () => { throw new Error('legacy resolveVariablesInObject should not be called'); },
            resolveVariablesInObjectWithExtra: () => { throw new Error('legacy resolveVariablesInObjectWithExtra should not be called'); },
        } as unknown as IEnvironmentConfigService;
        const httpService = {
            buildUrl: (url: string) => url,
        } as unknown as IHttpRequestService;

        const preparer = new RequestPreparer(envConfigService, httpService, new RequestPreprocessor());
        const prepared = await preparer.prepareRequest(
            { id: 'req', name: 'req', method: 'GET', url: 'https://api.example.test/{{shared}}' },
            'dev',
            env,
            undefined,
            {
                globals: { shared: 'from-global' },
                collection: { shared: 'from-collection' },
                environment: { shared: 'from-env' },
                runtimeGlobals: { shared: 'from-runtime-global' },
                iterationData: { shared: 'from-iteration' },
                local: { shared: 'from-local' },
            }
        );

        expect(prepared.url).toBe('https://api.example.test/from-local');
    });
});
