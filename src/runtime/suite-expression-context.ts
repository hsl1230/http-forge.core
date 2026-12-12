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
    const decodedVars = deserializeTypedRecord(state.vars as Record<string, unknown>);

    const variablesApi = {
      get: (key: string) => deserializeTypedValue(state.vars[key]),
      set: (key: string, value: unknown) => {
        if (typeof key === 'string' && key.trim()) state.vars[key] = serializeTypedValue(value);
      },
      unset: (key: string) => {
        if (typeof key === 'string' && key.trim()) delete state.vars[key];
      },
      has: (key: string) => Object.prototype.hasOwnProperty.call(state.vars, key),
      toObject: () => ({ ...decodedVars }),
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
      clear: () => container.environmentConfig.clearEnvironmentVariables(env),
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
      clear: () => container.environmentConfig.clearGlobalVariables(),
    };

    const pmApi = {
      variables: variablesApi,
      environment: environmentApi,
      globals: globalsApi,
      iterationData: {
        get: (key: string) => getIterationRow(iter)?.[key],
        has: (key: string) => Object.prototype.hasOwnProperty.call(getIterationRow(iter) ?? {}, key),
        toObject: () => ({ ...(getIterationRow(iter) ?? {}) }),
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
