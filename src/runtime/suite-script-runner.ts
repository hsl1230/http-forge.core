/**
 * Executes pre/post script nodes for a suite flow.
 *
 * Single Responsibility: resolve script source (inline/external/library) and
 * run it against the shared suite state. Kept out of the flow executor.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { ServiceContainer } from '../di/service-container';
import { resolveCollectionVariables } from '../infrastructure/collection/collection-variable-scope';
import type { PreRequestScriptContext, ResponseContext } from '../infrastructure/script/interfaces';
import type { ExecutionRequest } from '../types/types';
import { toStringRecord } from './execution-helpers';
import { toStringHeaders } from './suite-node-context';
import type { SuiteRunState } from './suite-run-state';

export interface SuiteScriptRunnerDeps {
  container: ServiceContainer;
  suite: any;
  suiteDir?: string;
  env: string;
  iterations: number;
  state: SuiteRunState;
  getIterationRow: (iter: number) => Record<string, unknown>;
}

export class SuiteScriptRunner {
  constructor(private readonly deps: SuiteScriptRunnerDeps) {}

  normalizeScript(script: unknown): string | undefined {
    if (typeof script === 'string') return script;
    if (Array.isArray(script)) {
      const lines = script.filter((part): part is string => typeof part === 'string');
      return lines.join('\n');
    }
    return undefined;
  }

  resolveNodeScriptSource(node: any): unknown {
    if (!node || typeof node !== 'object') return undefined;

    const { suite, suiteDir } = this.deps;
    const ref = typeof node.scriptRef === 'string' ? node.scriptRef.trim() : '';
    const explicitExternal = node.storage === 'external';

    if (!explicitExternal && node.script !== undefined) return node.script;

    if (ref && !ref.includes('{{') && suiteDir) {
      const scriptName = ref.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^scripts\//, '').replace(/\.js$/, '') + '.js';
      try {
        const scriptPath = path.join(suiteDir, 'scripts', scriptName);
        if (fs.existsSync(scriptPath)) return fs.readFileSync(scriptPath, 'utf-8');
      } catch {
        // fall through
      }
    }

    if (node.script !== undefined) return node.script;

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

  async run(
    script: unknown,
    node: any,
    iter: number,
    phase: 'pre' | 'post',
    options?: { request?: ExecutionRequest; response?: ResponseContext }
  ): Promise<{ modifiedRequest?: any; nextRequest?: string | null }> {
    const sourceCode = this.normalizeScript(script);
    if (!sourceCode || !sourceCode.trim()) return { modifiedRequest: undefined };

    const { container, env, iterations, state } = this.deps;
    const resolvedEnv = container.environmentConfig.getResolvedEnvironment(env);
    const initialGlobals = container.environmentConfig.getGlobalVariables();
    const requestContext = {
      url: options?.request?.url ?? state.lastResult?.executedRequest?.url ?? 'http://flow.local/node',
      method: options?.request?.method ?? state.lastResult?.executedRequest?.method ?? 'GET',
      headers: toStringHeaders(options?.request?.headers as Record<string, string | string[]> | undefined),
      body: options?.request?.body ?? null,
      params: options?.request?.params ?? {},
      query: options?.request?.query ?? {},
    };

    const collectionId = this.resolveCollectionId(node);
    const collectionVariables = resolveCollectionVariables(container.collection, collectionId);

    const scriptContext: PreRequestScriptContext = {
      request: requestContext,
      variables: toStringRecord(state.vars as Record<string, unknown>),
      collectionVariables,
      environmentVariables: resolvedEnv?.variables || {},
      globals: { ...initialGlobals },
      iterationData: { ...(this.deps.getIterationRow(iter) ?? {}) },
      environmentName: env,
      info: {
        eventName: phase === 'post' ? 'test' : 'prerequest',
        requestName: this.safeNodeName(node),
        requestId: String(node?.id ?? this.safeNodeName(node)),
        collectionName: this.deps.suite.name,
        iteration: iter,
        iterationCount: iterations,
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
      },
    };

    const session = container.scriptExecutor.createRequestSession(scriptContext);
    try {
      if (phase === 'post' && options?.response) {
        const postResult = await session.executePostResponse([{ code: sourceCode, filename: 'post-response.js' }], options.response);
        const scriptVariables = postResult.nonGlobalVariables ?? postResult.modifiedVariables;
        if (scriptVariables && typeof scriptVariables === 'object') {
          state.vars = { ...scriptVariables };
        }
        return { modifiedRequest: undefined, nextRequest: postResult.nextRequest };
      }

      const preResult = await session.executePreRequest([{ code: sourceCode, filename: 'pre-request.js' }]);
      if (!preResult.success) {
        throw new Error(preResult.error || 'Script execution failed');
      }
      const scriptVariables = preResult.nonGlobalVariables ?? preResult.modifiedVariables;
      if (scriptVariables && typeof scriptVariables === 'object') {
        state.vars = { ...scriptVariables };
      }
      return { modifiedRequest: preResult.modifiedRequest, nextRequest: preResult.nextRequest };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Suite ${phase}-script failed on node "${this.safeNodeName(node)}": ${message}`);
    } finally {
      session.dispose?.();
    }
  }

  private resolveCollectionId(node: any): string | undefined {
    const direct = node?.request?.collectionId ?? node?.collectionId;
    if (typeof direct === 'string' && direct) return direct;
    if (this.deps.state.lastCollectionId) return this.deps.state.lastCollectionId;

    const suite = this.deps.suite;
    const candidates = [
      ...(Array.isArray(suite?.requests) ? suite.requests : []),
      ...(Array.isArray(suite?.nodes) ? suite.nodes : []),
    ];
    const ids = new Set<string>();
    for (const candidate of candidates) {
      const id = candidate?.request?.collectionId ?? candidate?.collectionId;
      if (typeof id === 'string' && id) ids.add(id);
    }
    return ids.size === 1 ? [...ids][0] : undefined;
  }

  private safeNodeName(node: any): string {
    return node?.name || node?.label || node?.id || 'flow-node';
  }
}
