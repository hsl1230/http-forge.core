/**
 * Builds the `pm`/`ctx`/`hf` context used to evaluate suite conditions.
 * Kept separate from the flow runner so expression semantics are isolated.
 */
import type { ServiceContainer } from '../di/service-container';
import { deserializeTypedRecord, deserializeTypedValue, serializeTypedValue } from '../utils/typed-value';
import type { SuiteRunState } from './suite-run-state';

export interface SuiteExpressionContextDeps {
  container: ServiceContainer;
  env: string;
  state: SuiteRunState;
  getIterationRow: (iter: number) => Record<string, unknown>;
}

export function createSuiteExpressionContext(
  deps: SuiteExpressionContextDeps
): (node: any, iter: number) => Record<string, unknown> {
  const { container, env, state, getIterationRow } = deps;

  return (node: any, iter: number) => {
    const resolvedEnv = container.environmentConfig.getResolvedEnvironment(env);
    const environmentVariables = resolvedEnv?.variables ?? {};
    const globals = container.environmentConfig.getGlobalVariables() ?? {};
    const iterationRow = getIterationRow(iter) ?? {};
    const decodedVars = deserializeTypedRecord(state.vars as Record<string, unknown>);

    // Postman parity: `pm.variables` is the merged cascade used by scripts
    // (local → iteration data → environment → globals), so conditions resolve
    // values that were only set on the environment — e.g. by a folder `_setup`
    // hook. Writes still go to the run-state (local) tier and shadow the rest.
    const variablesApi = {
      get: (key: string) => {
        if (Object.prototype.hasOwnProperty.call(state.vars, key)) return deserializeTypedValue(state.vars[key]);
        if (key in iterationRow) return iterationRow[key];
        if (key in environmentVariables) return deserializeTypedValue(environmentVariables[key]);
        return deserializeTypedValue(globals[key]);
      },
      set: (key: string, value: unknown) => {
        if (typeof key === 'string' && key.trim()) state.vars[key] = serializeTypedValue(value);
      },
      unset: (key: string) => {
        if (typeof key === 'string' && key.trim()) delete state.vars[key];
      },
      has: (key: string) =>
        Object.prototype.hasOwnProperty.call(state.vars, key) ||
        key in iterationRow ||
        key in environmentVariables ||
        key in globals,
      toObject: () => ({ ...globals, ...environmentVariables, ...iterationRow, ...decodedVars }),
    };

    const environmentApi = {
      get: (key: string) => deserializeTypedValue(environmentVariables[key]),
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
      clear: () => container.environmentConfig.clearEnvironmentVariables(env),
    };

    const globalsApi = {
      get: (key: string) => deserializeTypedValue(globals[key]),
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
      clear: () => container.environmentConfig.clearGlobalVariables(),
    };

    const pmApi = {
      variables: variablesApi,
      environment: environmentApi,
      globals: globalsApi,
      iterationData: {
        get: (key: string) => iterationRow[key],
        has: (key: string) => Object.prototype.hasOwnProperty.call(iterationRow, key),
        toObject: () => ({ ...iterationRow }),
      },
    };

    return {
      vars: decodedVars,
      lastResult: state.lastResult,
      iteration: iter,
      node,
      pm: pmApi,
      ctx: pmApi,
      hf: pmApi,
    };
  };
}
