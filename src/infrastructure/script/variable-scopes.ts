/**
 * Variable Scopes
 *
 * Single Responsibility: Build the Postman-compatible variable scope objects
 * used inside the script sandbox (variables, globals, environment, collection,
 * merged cascade) with typed serialization and {{...}} replaceIn resolution.
 */

import { deserializeTypedValue, serializeTypedValue } from '../../utils/typed-value';
import { createScopedResolver, variableScopeLayers, VariableScope } from '../environment/variable-scope';
import { CommonScriptContext } from './interfaces';

/**
 * Factory for Postman-compatible variable scopes.
 *
 * Stateless aside from serialization helpers; instances are created once per
 * ScriptExecutor and shared across request sessions.
 */
export class VariableScopeFactory {
    /**
     * Serialize a value for storage. Non-string values are JSON-stringified with a type marker.
     * `undefined` is stored explicitly (JSON.stringify(undefined) yields JS undefined, which would
     * corrupt the marker into the literal "undefined"). It round-trips back to undefined and renders
     * empty, matching Postman (a variable set to undefined resolves to an empty string).
     */
    serializeValue(value: any): string {
        return serializeTypedValue(value);
    }

    /**
     * Deserialize a stored value. Values with the type marker are JSON-parsed back to native types.
     * Values without the marker (plain strings) are returned as-is.
     */
    deserializeValue(value: string | undefined): any {
        return deserializeTypedValue(value);
    }

    /**
     * Create a basic variable scope with get/set/has/unset/clear/toObject
     */
    createVariableScope(store: Record<string, string>) {
        return {
            get: (key: string) => this.deserializeValue(store[key]),
            set: (key: string, value: any) => { store[key] = this.serializeValue(value); },
            has(key: string) { return key in store; },
            unset(key: string) { delete store[key]; },
            clear() { Object.keys(store).forEach(key => delete store[key]); },
            toObject() { return { ...store }; }
        };
    }

    /**
     * Create the globals scope with change callbacks.
     * Globals are a special, environment-agnostic variable layer, so they are
     * persisted live through the same push-callback mechanism as environment
     * variables (see createEnvironmentScope) rather than a post-hoc diff.
     */
    createGlobalsScope(
        store: Record<string, string>,
        onChange: CommonScriptContext['onGlobalsChange']
    ) {
        const notifyChange = (action: 'set' | 'unset' | 'clear', key?: string, value?: string) => {
            if (onChange) onChange(action, key, value);
        };
        return {
            get: (key: string) => this.deserializeValue(store[key]),
            set: (key: string, value: any) => {
                const serialized = this.serializeValue(value);
                store[key] = serialized;
                notifyChange('set', key, serialized);
            },
            has(key: string) { return key in store; },
            unset(key: string) {
                delete store[key];
                notifyChange('unset', key);
            },
            clear() {
                Object.keys(store).forEach(key => delete store[key]);
                notifyChange('clear');
            },
            toObject() { return { ...store }; }
        };
    }

    /**
     * Create merged variable scope (Postman-style cascading lookup)
     */
    createMergedVariableScope(
        variables: Record<string, string>,
        environmentVariables: Record<string, string>,
        collectionVariables: Record<string, string>,
        globals: Record<string, string>,
        iterationData: Record<string, any> = {}
    ) {
        const currentScope = (): VariableScope => ({
            globals,
            collection: collectionVariables,
            environment: environmentVariables,
            iterationData,
            local: variables,
        });
        const scopeLayers = (includeGlobals: boolean = true): Array<Record<string, any>> =>
            variableScopeLayers(currentScope(), includeGlobals).filter(Boolean) as Array<Record<string, any>>;
        const layerValues = (includeGlobals: boolean): Record<string, string> =>
            Object.assign({}, ...scopeLayers(includeGlobals));

        const mergedScope = {
            get: (key: string) => {
                const layers = scopeLayers();
                for (let i = layers.length - 1; i >= 0; i--) {
                    const layer = layers[i];
                    if (key in layer) {
                        return layer === iterationData ? layer[key] : this.deserializeValue(layer[key]);
                    }
                }
                return undefined;
            },
            set: (key: string, value: any) => { variables[key] = this.serializeValue(value); },
            has(key: string) {
                return scopeLayers().some(layer => key in layer);
            },
            unset(key: string) { delete variables[key]; },
            clear() { Object.keys(variables).forEach(key => delete variables[key]); },
            toObject() {
                return layerValues(true);
            },
            // Returns all scopes EXCEPT globals — i.e. the variables that should be
            // passed as extraVariables for body resolution. Globals are excluded because
            // they have a separate fresh channel (runtimeGlobals) in createResolver;
            // including the session snapshot here would risk shadowing a fresh value
            // written by a previous request's post-response script.
            toLocalObject() {
                return layerValues(false);
            },
            /**
             * Postman-compatible replaceIn method. Delegates to the shared
             * VariableResolver (5-step pipeline + nested reference resolution)
             * over the live scope layers so script writes are visible immediately.
             */
            replaceIn(str: string): string {
                if (!str || typeof str !== 'string') {
                    return str;
                }
                return createScopedResolver(currentScope()).resolveString(str);
            }
        };

        return mergedScope;
    }

    /**
     * Create environment variable scope with change callbacks
     */
    createEnvironmentScope(
        environmentVariables: Record<string, string>,
        environmentName: string | undefined,
        onChange: CommonScriptContext['onEnvironmentChange'],
        isNewSignature: boolean
    ) {
        const notifyChange = (action: 'set' | 'unset' | 'clear', key?: string, value?: string) => {
            if (!onChange) return;
            if (isNewSignature) {
                (onChange as any)(action, key, value);
            } else {
                (onChange as any)(key || '', action === 'set' ? value : undefined);
            }
        };

        return {
            name: environmentName || '',
            get: (key: string) => this.deserializeValue(environmentVariables[key]),
            set: (key: string, value: any) => {
                const serialized = this.serializeValue(value);
                environmentVariables[key] = serialized;
                notifyChange('set', key, serialized);
            },
            has(key: string) { return key in environmentVariables; },
            unset(key: string) {
                delete environmentVariables[key];
                notifyChange('unset', key);
            },
            clear() {
                Object.keys(environmentVariables).forEach(key => delete environmentVariables[key]);
                notifyChange('clear');
            },
            toObject() { return { ...environmentVariables }; }
        };
    }
}
