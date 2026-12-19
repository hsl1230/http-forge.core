import { describe, expect, it } from 'vitest';
import { createSuiteExpressionContext } from '../runtime/suite-expression-context';
import { SuiteRunState } from '../runtime/suite-run-state';

function makeContainer(environmentVariables: Record<string, string>, globals: Record<string, string> = {}) {
    return {
        environmentConfig: {
            getResolvedEnvironment: () => ({ variables: { ...environmentVariables } }),
            getGlobalVariables: () => ({ ...globals }),
            setEnvironmentVariable: () => {},
            deleteEnvironmentVariable: () => {},
            clearEnvironmentVariables: () => {},
            setGlobalVariable: () => {},
            deleteGlobalVariable: () => {},
            clearGlobalVariables: () => {},
        },
    } as any;
}

function makeContext(
    stateVars: Record<string, unknown>,
    environmentVariables: Record<string, string> = {},
    globals: Record<string, string> = {},
    iterationRow: Record<string, unknown> = {}
) {
    const state = new SuiteRunState(stateVars);
    const context = createSuiteExpressionContext({
        container: makeContainer(environmentVariables, globals),
        env: 'dev',
        state,
        getIterationRow: () => iterationRow,
    });
    return { pm: (context({ id: 'node' } as any, 1) as any).pm, state };
}

describe('suite condition variable scope', () => {
    it('falls back to the environment when a variable is not set locally', () => {
        const { pm } = makeContext({}, { loggedIn: 'true' });

        expect(pm.variables.get('loggedIn')).toBe('true');
        expect(pm.environment.get('loggedIn')).toBe('true');
    });

    it('prefers a local variable over the environment', () => {
        const { pm } = makeContext({ loggedIn: 'false' }, { loggedIn: 'true' });

        expect(pm.variables.get('loggedIn')).toBe('false');
    });

    it('prefers iteration data over the environment but not over local variables', () => {
        const { pm } = makeContext({}, { user: 'env' }, {}, { user: 'row' });

        expect(pm.variables.get('user')).toBe('row');

        const { pm: localPm } = makeContext({ user: 'local' }, { user: 'env' }, {}, { user: 'row' });
        expect(localPm.variables.get('user')).toBe('local');
    });

    it('falls back to globals last', () => {
        const { pm } = makeContext({}, {}, { tenant: 'telus' });

        expect(pm.variables.get('tenant')).toBe('telus');
    });

    it('reports environment values through has() and toObject()', () => {
        const { pm } = makeContext({ local: 'yes' }, { loggedIn: 'true' });

        expect(pm.variables.has('loggedIn')).toBe(true);
        expect(pm.variables.has('missing')).toBe(false);
        expect(pm.variables.toObject()).toMatchObject({ local: 'yes', loggedIn: 'true' });
    });

    it('unset() reveals the environment value again', () => {
        const { pm } = makeContext({ loggedIn: 'false' }, { loggedIn: 'true' });

        pm.variables.unset('loggedIn');

        expect(pm.variables.get('loggedIn')).toBe('true');
    });

    it('keeps environment.get() scoped to the environment', () => {
        const { pm } = makeContext({ onlyLocal: 'x' }, {});

        expect(pm.variables.get('onlyLocal')).toBe('x');
        expect(pm.environment.get('onlyLocal')).toBeUndefined();
    });
});
