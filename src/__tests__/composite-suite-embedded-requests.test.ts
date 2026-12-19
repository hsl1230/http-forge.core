import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCompositeSuite } from '../infrastructure/test-suite/composite-plan';

function createSuite(id: string, nodes: any[], overrides: Record<string, unknown> = {}) {
    return {
        id,
        name: id,
        nodes,
        scripts: {},
        folderPath: '',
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
    };
}

function collectNodes(nodes: any[], type: string): any[] {
    const found: any[] = [];
    const visit = (list: any[]) => {
        for (const node of list || []) {
            if (!node || typeof node !== 'object') continue;
            if (String(node.type).toLowerCase() === type) found.push(node);
            for (const key of ['nodes', 'then', 'else', 'default']) {
                if (Array.isArray(node[key])) visit(node[key]);
            }
            if (Array.isArray(node.elseif)) {
                for (const branch of node.elseif) visit(branch?.nodes ?? []);
            }
            if (Array.isArray(node.cases)) {
                for (const branch of node.cases) visit(branch?.nodes ?? []);
            }
        }
    };
    visit(nodes);
    return found;
}

describe('buildCompositeSuite plan', () => {
    const workspaces: string[] = [];

    afterEach(() => {
        for (const workspace of workspaces) {
            fs.rmSync(workspace, { recursive: true, force: true });
        }
        workspaces.length = 0;
    });

    it('references every suite as an external suite block instead of inlining it', () => {
        const suitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-composite-plan-'));
        workspaces.push(suitesDir);

        const suiteA = createSuite('suite-a', [{ type: 'request', request: { requestId: 'a' } }], {
            name: 'Suite A',
            folderPath: 'sanity',
        });
        const suiteB = createSuite('suite-b', [{ type: 'request', request: { requestId: 'b' } }], {
            name: 'Suite B',
            folderPath: 'sanity/recording',
        });

        const composite = buildCompositeSuite([suiteA, suiteB], 'Composite', suitesDir);

        expect(composite.nodes).toHaveLength(2);
        const byRef = new Map((composite.nodes ?? []).map((node: any) => [node.suiteRef, node]));
        expect(byRef.get('sanity/suite-a')).toMatchObject({
            type: 'suite',
            name: 'Suite A',
            isolate: true,
            continueOnError: true,
        });
        expect(byRef.get('sanity/recording/suite-b')).toMatchObject({
            type: 'suite',
            name: 'Suite B',
            isolate: true,
            continueOnError: true,
        });

        // The old approach inlined suite content as blocks / request nodes.
        expect(collectNodes(composite.nodes as any[], 'block')).toHaveLength(0);
        expect(collectNodes(composite.nodes as any[], 'request')).toHaveLength(0);
    });

    it('never puts folder hooks in the composite plan (the runner brackets them)', () => {
        const suitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-composite-hooks-'));
        workspaces.push(suitesDir);

        // Root hook in flat format, folder hook in directory format.
        fs.writeFileSync(path.join(suitesDir, '_setup.suite.json'), JSON.stringify({ id: '_setup', nodes: [] }));
        fs.writeFileSync(path.join(suitesDir, '_teardown.suite.json'), JSON.stringify({ id: '_teardown', nodes: [] }));
        fs.mkdirSync(path.join(suitesDir, 'sanity', '_setup'), { recursive: true });
        fs.writeFileSync(
            path.join(suitesDir, 'sanity', '_setup', 'suite.json'),
            JSON.stringify({ id: '_setup', nodes: [] })
        );
        fs.writeFileSync(
            path.join(suitesDir, 'sanity', '_teardown.suite.json'),
            JSON.stringify({ id: '_teardown', nodes: [] })
        );

        const menuSuite = createSuite('sanity-pc-menu', [], { name: 'Menu', folderPath: 'sanity/page-composition' });
        const traySuite = createSuite('sanity-pc-tray', [], { name: 'Tray', folderPath: 'sanity/page-composition' });
        const recordingSuite = createSuite('sanity-user-recordings', [], { name: 'Recordings', folderPath: 'sanity/recording' });

        const composite = buildCompositeSuite([menuSuite, traySuite, recordingSuite], 'Composite', suitesDir);
        const plan = (composite.nodes as any[]).map((node) => `${node.type}:${node.suiteRef}`);

        expect(plan).toEqual([
            'suite:sanity/page-composition/sanity-pc-menu',
            'suite:sanity/page-composition/sanity-pc-tray',
            'suite:sanity/recording/sanity-user-recordings',
        ]);
        expect((composite.nodes as any[]).some((node) => node.hook === true)).toBe(false);
        // The runner still needs each suite's folder to bracket hooks per folder.
        expect((composite.nodes as any[]).map((node) => node.folderPath)).toEqual([
            'sanity/page-composition',
            'sanity/page-composition',
            'sanity/recording',
        ]);
    });

    it('emits suite blocks without hooks when the suites root is unavailable', () => {
        const suite = createSuite('suite-a', [], { name: 'Suite A', folderPath: 'sanity' });
        const composite = buildCompositeSuite([suite], 'Composite', undefined);

        expect(composite.nodes).toHaveLength(1);
        expect(composite.nodes?.[0]).toMatchObject({ type: 'suite', suiteRef: 'sanity/suite-a' });
    });

    it('never includes hook suites selected as regular suites', () => {
        const suitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-composite-hooks-'));
        workspaces.push(suitesDir);

        const regular = createSuite('suite-a', [], { name: 'Suite A', folderPath: 'sanity' });
        const hookSuite = createSuite('_setup', [], { name: '_setup', folderPath: 'sanity' });

        const composite = buildCompositeSuite([regular, hookSuite], 'Composite', suitesDir);

        expect((composite.nodes as any[]).map((node) => node.suiteRef)).toEqual(['sanity/suite-a']);
    });
});
