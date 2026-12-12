/**
 * Auto-generated composite run plans (folder-hooks spec §5.4).
 *
 * A composite plan references each suite through an external suite block
 * (`"type": "suite"`) instead of inlining its content as a block. Folder-level
 * `_setup`/`_teardown` hook suites bracket the plan exactly once per folder.
 * The plan is in-memory and is never persisted as a file.
 */

import * as crypto from 'crypto';
import type { TestSuite } from './interfaces';
import { resolveHookPath } from './hook-discovery';
import { suiteRefForSuite, suiteRefFromFilePath } from './suite-ref';

/** Build the node graph for a composite run (hooks deduped, suites as suite nodes). */
export function buildCompositeNodes(suites: TestSuite[], suitesDir?: string): any[] {
    const byFolder = new Map<string, TestSuite[]>();
    for (const suite of suites) {
        const folder = String(suite.folderPath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
        if (!byFolder.has(folder)) byFolder.set(folder, []);
        byFolder.get(folder)!.push(suite);
    }

    // Every folder on the path from the root to a suite's folder.
    const allFolders = new Set<string>();
    for (const folder of byFolder.keys()) {
        let current = folder;
        while (current) {
            allFolders.add(current);
            const index = current.lastIndexOf('/');
            current = index === -1 ? '' : current.slice(0, index);
        }
        allFolders.add('');
    }

    const nodes: any[] = [];

    const emitHook = (folder: string, hookName: '_setup' | '_teardown'): void => {
        if (!suitesDir) return;
        const hookPath = resolveHookPath(suitesDir, folder, hookName);
        if (!hookPath) return;
        nodes.push({
            type: 'suite',
            name: hookName,
            suiteRef: suiteRefFromFilePath(suitesDir, hookPath),
            hook: true,
            enabled: true,
        });
    };

    const runFolder = (folder: string): void => {
        emitHook(folder, '_setup');

        const children = [...allFolders]
            .filter((candidate) => {
                if (candidate === folder) return false;
                const parent = candidate.includes('/')
                    ? candidate.slice(0, candidate.lastIndexOf('/'))
                    : '';
                return parent === folder;
            })
            .sort();
        for (const child of children) runFolder(child);

        const suitesHere = [...(byFolder.get(folder) ?? [])]
            .sort((a, b) => String(a.name ?? '').localeCompare(String(b.name ?? '')));
        for (const suite of suitesHere) {
            nodes.push({
                type: 'suite',
                name: suite.name || suite.id,
                suiteRef: suiteRefForSuite(suite),
                // §3.5: pm.variables (and cookies) reset between suites and hooks.
                isolate: true,
                // A broken suite must not silently drop the rest of the plan.
                continueOnError: true,
                enabled: true,
            });
        }

        emitHook(folder, '_teardown');
    };

    runFolder('');
    return nodes;
}

/**
 * Build a virtual composite suite from multiple suites. Each suite becomes an
 * external suite block; folder hooks bracket the plan once per folder.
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
