/**
 * Run plans for folder-hooks (spec §3.1, §3.3, §5.4).
 *
 * - `buildCompositeNodes` builds the node graph of a composite run: each suite
 *   is an external suite block (`"type": "suite"`). The graph contains **only
 *   real suites** — folder hooks are never part of it.
 * - `buildSuiteRunScopes` builds the runner-owned scope tree that brackets the
 *   run: `_setup` hooks root-first, the folder's suites, then `_teardown` hooks
 *   leaf-first. Hook suites are collected here, so they execute exactly once
 *   per run regardless of iterations, and their teardown always runs.
 *
 * Plans are in-memory and never persisted.
 */

import * as crypto from 'crypto';
import type { TestSuite } from './interfaces';
import { resolveHookPath } from './hook-discovery';
import { isHookSuiteRef, suiteRefForSuite, suiteRefFromFilePath } from './suite-ref';

/** Build the node graph for a composite run (suites as external suite blocks). */
export function buildCompositeNodes(suites: TestSuite[], _suitesDir?: string): any[] {
    const folderOf = (suite: TestSuite): string =>
        String(suite.folderPath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');

    return suites
        // Hook suites are executed by the runner's hook brackets, never as suites.
        .filter((suite) => !isHookSuiteRef(suite.id) && !isHookSuiteRef(suite.name ?? ''))
        // Execution order: sibling folders sorted, then suites by name.
        .sort((a, b) => {
            const byFolder = folderOf(a).localeCompare(folderOf(b));
            return byFolder !== 0 ? byFolder : String(a.name ?? '').localeCompare(String(b.name ?? ''));
        })
        .map((suite) => {
            const folder = folderOf(suite);
            return {
                type: 'suite',
                name: suite.name || suite.id,
                suiteRef: suiteRefForSuite(suite),
                // Carried for the runner's folder scopes; never persisted.
                folderPath: folder || undefined,
                // §3.5: pm.variables (and cookies) reset between suites and hooks.
                isolate: true,
                // A broken suite must not silently drop the rest of the plan.
                continueOnError: true,
                enabled: true,
            };
        });
}

/**
 * Build a virtual composite suite from multiple suites. Each suite becomes an
 * external suite block; folder hooks are applied by the runner, not the plan.
 */
export function buildCompositeSuite(
    suites: TestSuite[],
    name: string,
    suitesDir?: string
): TestSuite {
    return {
        id: buildCompositeSuiteId(suites.map((suite) => suite.id)),
        name,
        nodes: buildCompositeNodes(suites, suitesDir) as any,
        config: {
            iterations: 1,
            delayBetweenRequests: 0,
            stopOnError: false,
            readFromSharedSession: false,
            writeToSharedSession: false,
            loadPersistedEnvironmentValues: false,
            usePersistentCookieJar: false,
        } as any,
        isTemporary: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
}

/** Stable id so the same suite combination reuses its run-history directory. */
export function buildCompositeSuiteId(suiteIds: readonly string[]): string {
    const sorted = [...new Set(suiteIds.map((id) => String(id).trim()).filter(Boolean))].sort();
    const digest = crypto
        .createHash('sha256')
        .update(sorted.join('\u0000'))
        .digest('hex')
        .slice(0, 16);
    return `composite-${digest}`;
}

/**
 * One folder scope of a run. Hooks are executed by the runner around the
 * scope's children suites, exactly once per run (spec §3.1 / §3.3).
 */
export interface SuiteRunScope {
    setup: any[];
    children: SuiteRunScope[];
    nodes: any[];
    teardown: any[];
}

export interface SuiteRunEntry {
    folderPath?: string;
    nodes: any[];
}

interface FolderScope {
    children: Map<string, FolderScope>;
    nodes: any[];
}

/**
 * Build the folder scope tree for a run: every ancestor folder of each entry
 * gets a scope, and a folder's own `_setup`/`_teardown` hooks bracket exactly
 * that scope. Missing hooks are skipped silently.
 */
export function buildSuiteRunScopes(entries: SuiteRunEntry[], suitesDir?: string): SuiteRunScope {
    const root: FolderScope = { children: new Map(), nodes: [] };

    for (const entry of entries) {
        const segments = String(entry.folderPath ?? '')
            .replace(/\\/g, '/')
            .replace(/^\/+|\/+$/g, '')
            .split('/')
            .filter(Boolean);
        let scope = root;
        for (const segment of segments) {
            let child = scope.children.get(segment);
            if (!child) {
                child = { children: new Map(), nodes: [] };
                scope.children.set(segment, child);
            }
            scope = child;
        }
        scope.nodes.push(...(Array.isArray(entry.nodes) ? entry.nodes : []));
    }

    const hookNodes = (folder: string, name: '_setup' | '_teardown'): any[] => {
        const hookPath = suitesDir ? resolveHookPath(suitesDir, folder, name) : null;
        // Runner-owned hook wrapper — exempt from the hook-target validation rule (§5.2).
        return hookPath
            ? [{ type: 'suite', suiteRef: suiteRefFromFilePath(suitesDir!, hookPath), hook: true }]
            : [];
    };

    const emit = (scope: FolderScope, folder: string): SuiteRunScope => ({
        setup: hookNodes(folder, '_setup'),
        children: [...scope.children.keys()].sort()
            .map((key) => emit(scope.children.get(key)!, folder ? `${folder}/${key}` : key)),
        nodes: scope.nodes,
        teardown: hookNodes(folder, '_teardown'),
    });

    return emit(root, '');
}

/** Flatten a scope tree into the hook + suite nodes it will execute. */
export function flattenRunScopes(scope: SuiteRunScope): any[] {
    return [
        ...scope.setup,
        ...scope.children.flatMap(flattenRunScopes),
        ...scope.nodes,
        ...scope.teardown,
    ];
}

/**
 * Resolve the run scopes for a standalone suite run:
 * - a composite plan (temporary) is grouped by each suite block's folder;
 * - any other suite is bracketed by its own folder hook chain;
 * - hook suites and collection runs are never bracketed.
 */
export function buildSuiteRunScopesForSuite(
    suite: TestSuite,
    rootNodes: any[],
    suitesDir?: string
): SuiteRunScope {
    const unbracketed: SuiteRunScope = { setup: [], children: [], nodes: rootNodes, teardown: [] };
    if (!suitesDir) return unbracketed;
    if (isHookSuiteRef(suite.id) || isHookSuiteRef(suite.name ?? '')) return unbracketed;

    if ((suite as any).isTemporary === true) {
        const suiteNodes = rootNodes.filter((node) => node && node.type === 'suite');
        if (suiteNodes.length === 0) return unbracketed;
        return buildSuiteRunScopes(
            suiteNodes.map((node) => ({ folderPath: node.folderPath, nodes: [node] })),
            suitesDir
        );
    }

    return buildSuiteRunScopes(
        [{ folderPath: (suite as any).folderPath, nodes: rootNodes }],
        suitesDir
    );
}
