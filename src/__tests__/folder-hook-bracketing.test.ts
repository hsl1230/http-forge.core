import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    buildSuiteRunScopes,
    buildSuiteRunScopesForSuite,
    flattenRunScopes,
    type SuiteRunScope,
} from '../infrastructure/test-suite/composite-plan';

function createSuite(id: string, overrides: Record<string, unknown> = {}) {
    return {
        id,
        name: id,
        nodes: [{ type: 'request', request: { requestId: `${id}-req`, collectionId: 'col-1' } }],
        scripts: {},
        config: {
            iterations: 1,
            delayBetweenRequests: 0,
            stopOnError: false,
            readFromSharedSession: false,
            writeToSharedSession: false,
        },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...overrides,
    } as any;
}

function writeHook(suitesDir: string, folder: string, name: '_setup' | '_teardown') {
    const dir = folder ? path.join(suitesDir, ...folder.split('/')) : suitesDir;
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${name}.suite.json`), JSON.stringify({ id: name, name, nodes: [] }));
}

function shape(scope: SuiteRunScope): string[] {
    return flattenRunScopes(scope).map((node: any) => `${node.type}:${node.suiteRef ?? node.request?.requestId}`);
}

describe('folder hook run scopes', () => {
    const workspaces: string[] = [];

    afterEach(() => {
        for (const workspace of workspaces) {
            fs.rmSync(workspace, { recursive: true, force: true });
        }
        workspaces.length = 0;
    });

    function makeSuitesDir(): string {
        const suitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-folder-hooks-'));
        workspaces.push(suitesDir);
        return suitesDir;
    }

    it('brackets a single suite with setup root-first and teardown leaf-first', () => {
        const suitesDir = makeSuitesDir();
        writeHook(suitesDir, '', '_setup');
        writeHook(suitesDir, '', '_teardown');
        writeHook(suitesDir, 'sanity', '_setup');
        writeHook(suitesDir, 'sanity', '_teardown');

        const suite = createSuite('my-suite', { name: 'My Suite', folderPath: 'sanity' });
        const scopes = buildSuiteRunScopesForSuite(suite, suite.nodes, suitesDir);

        expect(shape(scopes)).toEqual([
            'suite:_setup',
            'suite:sanity/_setup',
            'request:my-suite-req',
            'suite:sanity/_teardown',
            'suite:_teardown',
        ]);
        // Hooks are runner-owned wrappers, exempt from the hook-target rule (§5.2).
        expect(flattenRunScopes(scopes).filter((node: any) => node.hook === true).map((node: any) => node.suiteRef))
            .toEqual(['_setup', 'sanity/_setup', 'sanity/_teardown', '_teardown']);
        // The suite itself is untouched: hooks are never inlined into it.
        expect(suite.nodes).toHaveLength(1);
    });

    it('returns the suite unbracketed when no hooks exist', () => {
        const suitesDir = makeSuitesDir();
        const suite = createSuite('my-suite', { folderPath: 'sanity' });

        const scopes = buildSuiteRunScopesForSuite(suite, suite.nodes, suitesDir);

        expect(scopes.setup).toEqual([]);
        expect(scopes.teardown).toEqual([]);
        expect(shape(scopes)).toEqual(['request:my-suite-req']);
        expect(flattenRunScopes(scopes)[0]).toBe(suite.nodes[0]);
    });

    it('does not bracket hook suites themselves', () => {
        const suitesDir = makeSuitesDir();
        writeHook(suitesDir, 'sanity', '_setup');
        const hookSuite = createSuite('_setup', { name: '_setup', folderPath: 'sanity' });

        const scopes = buildSuiteRunScopesForSuite(hookSuite, hookSuite.nodes, suitesDir);

        expect(scopes.setup).toEqual([]);
        expect(shape(scopes)).toEqual(['request:_setup-req']);
    });

    it('groups a composite plan by folder with each folder hook executed once', () => {
        const suitesDir = makeSuitesDir();
        writeHook(suitesDir, 'sanity', '_setup');
        writeHook(suitesDir, 'sanity', '_teardown');
        writeHook(suitesDir, 'sanity/pc', '_setup');
        writeHook(suitesDir, 'sanity/pc', '_teardown');

        const scopes = buildSuiteRunScopes([
            { folderPath: 'sanity/pc', nodes: [{ type: 'suite', suiteRef: 'sanity/pc/menu' }] },
            { folderPath: 'sanity/pc', nodes: [{ type: 'suite', suiteRef: 'sanity/pc/tray' }] },
            { folderPath: 'sanity/recording', nodes: [{ type: 'suite', suiteRef: 'sanity/recording/one' }] },
        ], suitesDir);

        expect(shape(scopes)).toEqual([
            'suite:sanity/_setup',
            'suite:sanity/pc/_setup',
            'suite:sanity/pc/menu',
            'suite:sanity/pc/tray',
            'suite:sanity/pc/_teardown',
            'suite:sanity/recording/one',
            'suite:sanity/_teardown',
        ]);
        // Shared ancestor hooks fire once, on the `sanity` scope.
        const sanityScope = scopes.children[0];
        expect(sanityScope.setup.map((node: any) => node.suiteRef)).toEqual(['sanity/_setup']);
        expect(sanityScope.teardown.map((node: any) => node.suiteRef)).toEqual(['sanity/_teardown']);
        expect(sanityScope.children.map((child) => child.nodes.length)).toEqual([2, 1]);
        expect(sanityScope.children[0].setup.map((node: any) => node.suiteRef)).toEqual(['sanity/pc/_setup']);
    });
});
