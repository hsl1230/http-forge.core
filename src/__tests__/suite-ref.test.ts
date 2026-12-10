import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
    assertValidSuitePlan,
    isHookSuiteRef,
    loadSuiteReferencePreview,
    resolveSuiteRef,
    suiteRefForSuite,
    suiteRefFromFilePath,
} from '../infrastructure/test-suite/suite-ref';
import { migrateLegacyNodeScripts } from '../infrastructure/test-suite/legacy-node-scripts';

function writeSuite(filePath: string, nodes: any[] = [], name = 'Suite'): void {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify({ id: path.basename(path.dirname(filePath)), name, nodes }, null, 2));
}

describe('suite references', () => {
    const roots: string[] = [];

    afterEach(() => {
        for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
        roots.length = 0;
    });

    function makeRoot(): string {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-suite-ref-'));
        roots.push(root);
        return root;
    }

    it('prefers the directory format over the flat format', () => {
        const suitesDir = makeRoot();
        writeSuite(path.join(suitesDir, 'sanity', 'menu', 'suite.json'));
        fs.writeFileSync(
            path.join(suitesDir, 'sanity', 'menu.suite.json'),
            JSON.stringify({ id: 'menu', nodes: [] })
        );

        const resolved = resolveSuiteRef(suitesDir, 'sanity/menu');
        expect(resolved?.filePath).toBe(path.join(suitesDir, 'sanity', 'menu', 'suite.json'));
        expect(resolved?.dir).toBe(path.join(suitesDir, 'sanity', 'menu'));
        expect(resolved?.ref).toBe('sanity/menu');
    });

    it('resolves the legacy flat file format', () => {
        const suitesDir = makeRoot();
        fs.mkdirSync(path.join(suitesDir, 'sanity'), { recursive: true });
        fs.writeFileSync(
            path.join(suitesDir, 'sanity', 'menu.suite.json'),
            JSON.stringify({ id: 'menu', nodes: [] })
        );

        const resolved = resolveSuiteRef(suitesDir, 'sanity/menu');
        expect(resolved?.filePath).toBe(path.join(suitesDir, 'sanity', 'menu.suite.json'));
        expect(resolved?.ref).toBe('sanity/menu');
    });

    it('accepts an extension or suite.json suffix in the ref', () => {
        const suitesDir = makeRoot();
        writeSuite(path.join(suitesDir, 'sanity', 'menu', 'suite.json'));

        expect(resolveSuiteRef(suitesDir, 'sanity/menu/suite.json')?.ref).toBe('sanity/menu');
        expect(resolveSuiteRef(suitesDir, 'sanity/menu.suite.json')?.ref).toBe('sanity/menu');
    });

    it('resolves absolute paths for planner-generated hook wrappers', () => {
        const suitesDir = makeRoot();
        const hookFile = path.join(suitesDir, 'sanity', '_setup.suite.json');
        fs.mkdirSync(path.dirname(hookFile), { recursive: true });
        fs.writeFileSync(hookFile, JSON.stringify({ id: '_setup', nodes: [] }));

        const resolved = resolveSuiteRef(suitesDir, hookFile);
        expect(resolved?.ref).toBe('sanity/_setup');
        expect(resolved?.filePath).toBe(hookFile);
    });

    it('returns undefined for a missing ref', () => {
        const suitesDir = makeRoot();
        expect(resolveSuiteRef(suitesDir, 'sanity/missing')).toBeUndefined();
    });

    it('builds refs from suite ids and file paths', () => {
        expect(suiteRefForSuite({ id: 'menu', folderPath: 'sanity' })).toBe('sanity/menu');
        expect(suiteRefForSuite({ id: 'menu', folderPath: '' })).toBe('menu');

        const suitesDir = makeRoot();
        expect(suiteRefFromFilePath(suitesDir, path.join(suitesDir, 'sanity', '_setup.suite.json')))
            .toBe('sanity/_setup');
        expect(suiteRefFromFilePath(suitesDir, path.join(suitesDir, 'sanity', '_setup', 'suite.json')))
            .toBe('sanity/_setup');
        expect(isHookSuiteRef('sanity/_teardown')).toBe(true);
        expect(isHookSuiteRef('sanity/_teardown/suite.json')).toBe(true);
        expect(isHookSuiteRef('sanity/menu')).toBe(false);
    });

    it('rejects missing references at plan-build time', () => {
        const suitesDir = makeRoot();
        expect(() => assertValidSuitePlan([{ type: 'suite', suiteRef: 'sanity/missing' }], suitesDir))
            .toThrow(/Suite reference not found: "sanity\/missing"/);
    });

    it('rejects references to hook suites unless the node is a planner hook wrapper', () => {
        const suitesDir = makeRoot();
        writeSuite(path.join(suitesDir, 'sanity', '_setup', 'suite.json'));

        expect(() => assertValidSuitePlan([{ type: 'suite', suiteRef: 'sanity/_setup' }], suitesDir))
            .toThrow(/hook suite/);
        expect(() =>
            assertValidSuitePlan([{ type: 'suite', suiteRef: 'sanity/_setup', hook: true }], suitesDir)
        ).not.toThrow();
    });

    it('detects circular suite references with the full cycle', () => {
        const suitesDir = makeRoot();
        writeSuite(path.join(suitesDir, 'a', 'suite.json'), [{ type: 'suite', suiteRef: 'b' }]);
        writeSuite(path.join(suitesDir, 'b', 'suite.json'), [{ type: 'suite', suiteRef: 'a' }]);

        expect(() => assertValidSuitePlan([{ type: 'suite', suiteRef: 'a' }], suitesDir))
            .toThrow(/Circular suite reference: a → b → a/);
    });

    it('accepts nested suite references and resolves them', () => {
        const suitesDir = makeRoot();
        writeSuite(path.join(suitesDir, 'a', 'suite.json'), [{ type: 'suite', suiteRef: 'b' }]);
        writeSuite(path.join(suitesDir, 'b', 'suite.json'), [{ type: 'request', request: { requestId: 'r' } }]);

        expect(() => assertValidSuitePlan([{ type: 'suite', suiteRef: 'a' }], suitesDir)).not.toThrow();
    });

    it('migrates legacy suitePath nodes to suiteRef on load', () => {
        const nodes = migrateLegacyNodeScripts([
            { type: 'suite', name: 'Legacy', suitePath: 'sanity/legacy' },
            { type: 'suite', name: 'Modern', suiteRef: 'sanity/modern' },
            { type: 'suite', name: 'Both', suiteRef: 'sanity/keep', suitePath: 'sanity/drop' },
            {
                type: 'block',
                name: 'Nested',
                nodes: [{ type: 'suite', name: 'Inner', suitePath: 'sanity/inner' }],
            },
        ]) as any[];

        expect(nodes[0]).toMatchObject({ type: 'suite', suiteRef: 'sanity/legacy' });
        expect(nodes[0].suitePath).toBeUndefined();
        expect(nodes[1]).toMatchObject({ type: 'suite', suiteRef: 'sanity/modern' });
        expect(nodes[2]).toMatchObject({ type: 'suite', suiteRef: 'sanity/keep' });
        expect(nodes[2].suitePath).toBeUndefined();
        expect(nodes[3].nodes[0]).toMatchObject({ type: 'suite', suiteRef: 'sanity/inner' });
    });

    it('loads a read-only reference preview with external content resolved', () => {
        const suitesDir = makeRoot();
        writeSuite(
            path.join(suitesDir, 'ref', 'suite.json'),
            [{ type: 'block', name: 'External', storage: 'external', blockRef: 'blocks/x.block.json' }],
            'Reference Suite'
        );
        fs.mkdirSync(path.join(suitesDir, 'ref', 'blocks'), { recursive: true });
        fs.writeFileSync(
            path.join(suitesDir, 'ref', 'blocks', 'x.block.json'),
            JSON.stringify({ id: 'x', name: 'X', nodes: [{ type: 'script', name: 'Inner', script: 'pm.test("x", () => {});' }] })
        );

        const preview = loadSuiteReferencePreview(suitesDir, 'ref');
        expect(preview?.ref).toBe('ref');
        expect(preview?.name).toBe('Reference Suite');
        expect(preview?.nodes[0].nodes[0]).toMatchObject({ type: 'script', name: 'Inner' });
        expect(loadSuiteReferencePreview(suitesDir, 'missing')).toBeUndefined();
    });
});
