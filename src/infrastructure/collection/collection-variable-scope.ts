/**
 * Collection Variable Scope
 *
 * Single Responsibility: read a collection's file values plus runtime locals
 * through a minimal optional surface shared by executors and consumers.
 */

export interface CollectionVariableSource {
    getCollectionVariables?(collectionId: string): Record<string, string>;
    getCollectionVariableLocals?(collectionId: string): Record<string, string>;
}

export function resolveCollectionVariables(
    source: CollectionVariableSource | undefined,
    collectionId: string | undefined
): Record<string, string> {
    if (!source || !collectionId) {
        return {};
    }
    return {
        ...(source.getCollectionVariables?.(collectionId) ?? {}),
        ...(source.getCollectionVariableLocals?.(collectionId) ?? {}),
    };
}
