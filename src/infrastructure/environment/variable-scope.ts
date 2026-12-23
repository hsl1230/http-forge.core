/**
 * Shared Variable Scope
 *
 * Single source of truth for the Postman variable cascade
 * (`globals < collection < environment < runtimeGlobals < iterationData < local`).
 * Shared by Request Tester preview/execution, RequestPreparer, suite execution,
 * and direct collection runs.
 */

import { VariableResolver } from './variable-interpolator';

export interface VariableScope {
    /** Persisted global variables (_global.json + _global.local.json). */
    globals?: Record<string, string>;
    /** Collection file values plus runtime collection locals. */
    collection?: Record<string, string>;
    /** Environment file values, locals and secrets. */
    environment?: Record<string, string>;
    /** Runtime pm.globals.set() writes — above environment, below iteration/local. */
    runtimeGlobals?: Record<string, string>;
    /** Represents a single data-file row. */
    iterationData?: Record<string, any>;
    /** Request-local variables (pm.variables.set / session variables). */
    local?: Record<string, string>;
}

export interface EnvironmentVariableScopeSource {
    getGlobalVariables?(): Record<string, string>;
    getGlobalVariableLocals?(): Record<string, string>;
}

/**
 * Ordered cascade layers for a scope (`globals < collection < environment <
 * runtimeGlobals < iterationData < local`), lowest precedence first.
 */
export function variableScopeLayers(
    scope: VariableScope,
    includeGlobals: boolean = true
): Array<Record<string, any> | undefined> {
    return [
        includeGlobals ? scope.globals : undefined,
        scope.collection,
        scope.environment,
        includeGlobals ? scope.runtimeGlobals : undefined,
        scope.iterationData,
        scope.local,
    ];
}

/** Flatten a scope using the Postman cascade. Deterministic: later layers win. */
export function mergeVariableScopes(
    scope: VariableScope,
    includeGlobals: boolean = true
): Record<string, string> {
    const merged: Record<string, string> = {};
    for (const layer of variableScopeLayers(scope, includeGlobals)) {
        for (const [key, value] of Object.entries(layer ?? {})) {
            if (value !== undefined) {
                merged[key] = typeof value === 'string' ? value : String(value);
            }
        }
    }
    return merged;
}

/** Create a resolver for a scope; `extraVariables` sit above every layer. */
export function createScopedResolver(
    scope: VariableScope,
    extraVariables?: Record<string, string>
): VariableResolver {
    const variables = mergeVariableScopes(scope);
    return new VariableResolver({
        globals: {},
        collectionVariables: {},
        environmentVariables: {},
        variables: extraVariables ? { ...variables, ...extraVariables } : variables,
    });
}

/** Assemble a scope from an environment service plus explicit caller layers. */
export function createVariableScope(
    source: EnvironmentVariableScopeSource,
    options: {
        environment?: Record<string, string>;
        collectionVariables?: Record<string, string>;
        iterationData?: Record<string, any>;
        localVariables?: Record<string, string>;
    } = {}
): VariableScope {
    return {
        globals: source.getGlobalVariables?.() ?? {},
        collection: options.collectionVariables ?? {},
        environment: options.environment ?? {},
        runtimeGlobals: source.getGlobalVariableLocals?.() ?? {},
        iterationData: options.iterationData ?? {},
        local: options.localVariables ?? {},
    };
}
