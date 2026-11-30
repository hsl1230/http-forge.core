import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { materializeExternalContent } from '../infrastructure/test-suite/external-content';
import { TestSuiteService } from '../infrastructure/test-suite/test-suite-service';

const tmpDirs: string[] = [];

function makeService(): { service: TestSuiteService; suitesDir: string } {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-suite-audit-'));
    tmpDirs.push(root);
    const suitesDir = path.join(root, 'suites');
    fs.mkdirSync(suitesDir, { recursive: true });
    const configService: any = { getSuitesPath: () => suitesDir };
    const collectionService: any = {};
    const service = new TestSuiteService(collectionService, configService, { watch: false });
    return { service, suitesDir };
}

function suite(id: string, name: string, overrides: any = {}) {
    return {
        id,
        name,
        nodes: [],
        scripts: {},
        config: { iterations: 1, delayBetweenRequests: 0, stopOnError: false },
        createdAt: Date.now(),
        updatedAt: Date.now(),
        ...overrides,
    } as any;
}

function readSuiteJson(suitesDir: string, id: string): any {
    return JSON.parse(fs.readFileSync(path.join(suitesDir, id, 'suite.json'), 'utf-8'));
}

afterEach(() => {
    for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
    tmpDirs.length = 0;
});

describe('TestSuiteService storage modes', () => {
    it('saving one suite must not delete other suites', async () => {
        const { service, suitesDir } = makeService();
        await service.updateSuite(suite('alpha', 'Alpha'));
        await service.updateSuite(suite('beta', 'Beta'));

        expect(fs.existsSync(path.join(suitesDir, 'alpha', 'suite.json'))).toBe(true);
        expect(fs.existsSync(path.join(suitesDir, 'beta', 'suite.json'))).toBe(true);
    });

    it('deleting a legacy flat suite must not delete the entire suites directory', async () => {
        const { service, suitesDir } = makeService();
        await service.updateSuite(suite('alpha', 'Alpha'));

        fs.writeFileSync(path.join(suitesDir, 'legacy.suite.json'), JSON.stringify(suite('legacy', 'Legacy')), 'utf-8');
        service.loadSuites();

        const ok = await service.deleteSuite('legacy');
        expect(ok).toBe(true);
        expect(fs.existsSync(path.join(suitesDir, 'legacy.suite.json'))).toBe(false);
        expect(fs.existsSync(path.join(suitesDir, 'alpha', 'suite.json'))).toBe(true);
    });

    it('writes external script content to scripts/ and removes it from JSON', async () => {
        const { service, suitesDir } = makeService();
        const node = { type: 'script', name: 'Setup', storage: 'external', scriptRef: 'setup', script: 'console.log(1);' };
        await service.updateSuite(suite('s1', 'S1', { nodes: [node] }));

        const scriptPath = path.join(suitesDir, 's1', 'scripts', 'setup.js');
        expect(fs.readFileSync(scriptPath, 'utf-8')).toBe('console.log(1);');
        expect(fs.existsSync(scriptPath)).toBe(true);

        const saved = readSuiteJson(suitesDir, 's1');
        expect(saved.nodes[0].script).toBeUndefined();
        expect(saved.nodes[0].storage).toBe('external');
        expect(saved.nodes[0].scriptRef).toBe('setup');
        expect(saved.scripts?.['setup']).toBeUndefined();
    });

    it('migrates legacy request-node scripts to adjacent script nodes', async () => {
        const { service, suitesDir } = makeService();
        const legacy = suite('legacy-scripts', 'Legacy Scripts', {
            nodes: [{
                type: 'request',
                name: 'Login',
                request: {
                    collectionId: 'c1',
                    collectionName: 'C',
                    requestId: 'r1',
                    name: 'Login',
                    method: 'POST',
                    folderPath: '',
                },
                preRequestScript: ["pm.variables.set('before', true);"],
                postResponseScript: ["pm.variables.set('after', pm.response.code);"],
            }, {
                type: 'request',
                name: 'Gated',
                condition: "!!pm.variables.get('token')",
                request: {
                    collectionId: 'c1',
                    collectionName: 'C',
                    requestId: 'r2',
                    name: 'Gated',
                    method: 'GET',
                    folderPath: '',
                },
                preRequestScript: ["pm.variables.set('gatedBefore', true);"],
                postResponseScript: ["pm.variables.set('gatedAfter', true);"],
            }],
        });
        fs.mkdirSync(path.join(suitesDir, 'legacy-scripts'), { recursive: true });
        fs.writeFileSync(path.join(suitesDir, 'legacy-scripts', 'suite.json'), JSON.stringify(legacy), 'utf-8');

        service.loadSuites();
        const loaded = await service.getSuite('legacy-scripts');
        expect(loaded?.nodes.map((node) => node.type)).toEqual(['script', 'request', 'script', 'block']);
        expect((loaded?.nodes[0] as any).phase).toBe('pre');
        expect((loaded?.nodes[0] as any).script).toContain("set('before'");
        expect((loaded?.nodes[2] as any).phase).toBe('post');
        expect((loaded?.nodes[2] as any).script).toContain("set('after'");

        const gatedBlock = loaded?.nodes[3] as any;
        expect(gatedBlock.condition).toBe("!!pm.variables.get('token')");
        expect(gatedBlock.nodes.map((node: any) => node.type)).toEqual(['script', 'request', 'script']);
        expect(gatedBlock.nodes[1].condition).toBeUndefined();

        await service.updateSuite(loaded!);
        const saved = readSuiteJson(suitesDir, 'legacy-scripts');
        expect(saved.nodes.map((node: any) => node.type)).toEqual(['script', 'request', 'script', 'block']);
        expect(saved.nodes[1].preRequestScript).toBeUndefined();
        expect(saved.nodes[1].postResponseScript).toBeUndefined();
        expect(saved.nodes[3].nodes[1].preRequestScript).toBeUndefined();
        expect(saved.nodes[3].nodes[1].postResponseScript).toBeUndefined();
    });

    it('loads external scripts lazily and moves content back inline on switch', async () => {
        const { service, suitesDir } = makeService();
        fs.mkdirSync(path.join(suitesDir, 's2', 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(suitesDir, 's2', 'scripts', 'setup.js'), 'let x = 1;', 'utf-8');
        fs.writeFileSync(path.join(suitesDir, 's2', 'suite.json'), JSON.stringify(suite('s2', 'S2', {
            nodes: [{ type: 'script', name: 'Setup', storage: 'external', scriptRef: 'setup' }],
        })), 'utf-8');

        service.loadSuites();
        const loaded = await service.getSuite('s2');
        expect(loaded!.nodes[0]).toMatchObject({ storage: 'external', scriptRef: 'setup' });
        expect((loaded!.nodes[0] as any).script).toBeUndefined();

        // Switch to inline and save
        const node = loaded!.nodes[0] as any;
        node.storage = 'inline';
        await service.updateSuite(loaded!);

        const saved = readSuiteJson(suitesDir, 's2');
        expect(saved.nodes[0].script).toBe('let x = 1;');
        expect(saved.nodes[0].scriptRef).toBeUndefined();
        expect(fs.existsSync(path.join(suitesDir, 's2', 'scripts', 'setup.js'))).toBe(false);
    });

    it('writes external block nodes to blocks/ and clears them from JSON', async () => {
        const { service, suitesDir } = makeService();
        const node = {
            type: 'block',
            name: 'Auth Flow',
            storage: 'external',
            blockRef: 'auth',
            nodes: [{ type: 'script', name: 'Inner', script: 'inner();' }],
        };
        await service.updateSuite(suite('s3', 'S3', { nodes: [node] }));

        const blockPath = path.join(suitesDir, 's3', 'blocks', 'auth.block.json');
        const block = JSON.parse(fs.readFileSync(blockPath, 'utf-8'));
        expect(block.nodes).toHaveLength(1);

        const saved = readSuiteJson(suitesDir, 's3');
        expect(saved.nodes[0].storage).toBe('external');
        expect(saved.nodes[0].blockRef).toBe('blocks/auth.block.json');
        expect(saved.nodes[0].nodes).toEqual([]);
    });

    it('moves external block nodes back inline and deletes the file on switch', async () => {
        const { service, suitesDir } = makeService();
        fs.mkdirSync(path.join(suitesDir, 's4', 'blocks'), { recursive: true });
        fs.writeFileSync(path.join(suitesDir, 's4', 'blocks', 'auth.block.json'), JSON.stringify({
            id: 'auth', name: 'Auth', nodes: [{ type: 'script', name: 'Inner', script: 'inner();' }],
        }), 'utf-8');
        fs.writeFileSync(path.join(suitesDir, 's4', 'suite.json'), JSON.stringify(suite('s4', 'S4', {
            nodes: [{ type: 'block', name: 'Auth', storage: 'external', blockRef: 'blocks/auth.block.json', nodes: [] }],
        })), 'utf-8');

        service.loadSuites();
        const loaded = await service.getSuite('s4');
        (loaded!.nodes[0] as any).storage = 'inline';
        await service.updateSuite(loaded!);

        const saved = readSuiteJson(suitesDir, 's4');
        expect(saved.nodes[0].nodes).toHaveLength(1);
        expect(saved.nodes[0].blockRef).toBeUndefined();
        expect(fs.existsSync(path.join(suitesDir, 's4', 'blocks', 'auth.block.json'))).toBe(false);
    });

    it('does not truncate a lazily-loaded external block when saving', async () => {
        const { service, suitesDir } = makeService();
        fs.mkdirSync(path.join(suitesDir, 's5', 'blocks'), { recursive: true });
        fs.writeFileSync(path.join(suitesDir, 's5', 'blocks', 'auth.block.json'), JSON.stringify({
            id: 'auth', name: 'Auth', nodes: [{ type: 'script', name: 'Inner', script: 'inner();' }],
        }), 'utf-8');
        fs.writeFileSync(path.join(suitesDir, 's5', 'suite.json'), JSON.stringify(suite('s5', 'S5', {
            nodes: [{ type: 'block', name: 'Auth', storage: 'external', blockRef: 'blocks/auth.block.json', nodes: [] }],
        })), 'utf-8');

        service.loadSuites();
        const loaded = await service.getSuite('s5');
        await service.updateSuite(loaded!);

        const block = JSON.parse(fs.readFileSync(path.join(suitesDir, 's5', 'blocks', 'auth.block.json'), 'utf-8'));
        expect(block.nodes).toHaveLength(1);
    });

    it('saveBlockFile moves inline script content to an external file and clears it', () => {
        const { service, suitesDir } = makeService();
        const suiteDir = path.join(suitesDir, 's8');
        const blockPath = path.join(suiteDir, 'blocks', 'setup.block.json');

        service.saveBlockFile(blockPath, suiteDir, {
            id: 'Setup',
            name: 'Setup',
            nodes: [
                { type: 'script', name: 'Setup vars', storage: 'external', scriptRef: 'vars', script: 'pm.variables.set("x", 1);' },
            ],
        });

        expect(fs.readFileSync(path.join(suiteDir, 'scripts', 'vars.js'), 'utf-8'))
            .toBe('pm.variables.set("x", 1);');
        const saved = JSON.parse(fs.readFileSync(blockPath, 'utf-8'));
        expect(saved.nodes[0].script).toBeUndefined();
        expect(saved.nodes[0].storage).toBe('external');
        expect(saved.nodes[0].scriptRef).toBe('vars');
    });

    it('does not overwrite an existing external script with a stale library copy', () => {
        const { service, suitesDir } = makeService();
        const suiteDir = path.join(suitesDir, 's9');
        const blockPath = path.join(suiteDir, 'blocks', 'setup.block.json');
        fs.mkdirSync(path.join(suiteDir, 'scripts'), { recursive: true });
        fs.writeFileSync(path.join(suiteDir, 'scripts', 'vars.js'), 'fresh();', 'utf-8');

        service.saveBlockFile(blockPath, suiteDir, {
            id: 'Setup',
            name: 'Setup',
            nodes: [{ type: 'script', storage: 'external', scriptRef: 'vars' }],
        }, { vars: 'stale();' });

        expect(fs.readFileSync(path.join(suiteDir, 'scripts', 'vars.js'), 'utf-8')).toBe('fresh();');
    });

    it('saving a suite persists external scripts nested in a loaded external block', async () => {
        const { service, suitesDir } = makeService();
        const blockNode = {
            type: 'block',
            name: 'Setup',
            storage: 'external',
            blockRef: 'setup',
            nodes: [
                { type: 'script', name: 'Vars', storage: 'external', scriptRef: 'vars', script: 'nested();' },
            ],
        };
        await service.updateSuite(suite('s10', 'S10', { nodes: [blockNode] }));

        expect(fs.readFileSync(path.join(suitesDir, 's10', 'scripts', 'vars.js'), 'utf-8'))
            .toBe('nested();');
        const block = JSON.parse(fs.readFileSync(path.join(suitesDir, 's10', 'blocks', 'setup.block.json'), 'utf-8'));
        expect(block.nodes).toHaveLength(1);
        expect(block.nodes[0].script).toBeUndefined();
        expect(block.nodes[0].storage).toBe('external');

        const saved = readSuiteJson(suitesDir, 's10');
        expect(saved.nodes[0].blockRef).toBe('blocks/setup.block.json');
        expect(saved.nodes[0].nodes).toEqual([]);
    });

    it('saving a suite flushes external scripts inside an unexpanded external block', async () => {
        const { service, suitesDir } = makeService();
        const suiteDir = path.join(suitesDir, 's11');
        fs.mkdirSync(path.join(suiteDir, 'blocks'), { recursive: true });
        fs.writeFileSync(path.join(suiteDir, 'blocks', 'setup.block.json'), JSON.stringify({
            id: 'setup', name: 'Setup', nodes: [
                { type: 'script', storage: 'external', scriptRef: 'vars', script: 'lazyNested();' },
            ],
        }), 'utf-8');
        fs.writeFileSync(path.join(suiteDir, 'suite.json'), JSON.stringify(suite('s11', 'S11', {
            nodes: [{ type: 'block', name: 'Setup', storage: 'external', blockRef: 'blocks/setup.block.json', nodes: [] }],
        })), 'utf-8');

        service.loadSuites();
        const loaded = await service.getSuite('s11');
        await service.updateSuite(loaded!);

        expect(fs.readFileSync(path.join(suiteDir, 'scripts', 'vars.js'), 'utf-8')).toBe('lazyNested();');
        const block = JSON.parse(fs.readFileSync(path.join(suiteDir, 'blocks', 'setup.block.json'), 'utf-8'));
        expect(block.nodes[0].script).toBeUndefined();
    });

    it('materializes external scripts and blocks for execution', () => {
        const { suitesDir } = makeService();
        const suiteDir = path.join(suitesDir, 's7');
        fs.mkdirSync(path.join(suiteDir, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(suiteDir, 'blocks'), { recursive: true });
        fs.writeFileSync(path.join(suiteDir, 'scripts', 'setup.js'), 'setup();', 'utf-8');
        fs.writeFileSync(path.join(suiteDir, 'blocks', 'auth.block.json'), JSON.stringify({
            id: 'auth', name: 'Auth', nodes: [{ type: 'script', scriptRef: 'inner' }],
        }), 'utf-8');
        fs.writeFileSync(path.join(suiteDir, 'scripts', 'inner.js'), 'inner();', 'utf-8');

        const resolved = materializeExternalContent([
            { type: 'script', storage: 'external', scriptRef: 'setup' },
            { type: 'block', storage: 'external', blockRef: 'auth', nodes: [] },
        ], suiteDir);

        expect(resolved[0].script).toBe('setup();');
        expect(resolved[1].nodes).toHaveLength(1);
        expect(resolved[1].nodes[0].script).toBe('inner();');
    });

    it('preserves legacy inline scriptRef keys (does not create external files)', async () => {
        const { service, suitesDir } = makeService();
        const node = { type: 'script', name: 'Shared', scriptRef: 'shared' };
        await service.updateSuite(suite('s6', 'S6', { nodes: [node], scripts: { shared: 'console.log(2);' } }));

        expect(fs.existsSync(path.join(suitesDir, 's6', 'scripts', 'shared.js'))).toBe(false);
        const saved = readSuiteJson(suitesDir, 's6');
        expect(saved.nodes[0].scriptRef).toBe('shared');
        expect(saved.scripts.shared).toBe('console.log(2);');
    });

    it('round-trips collection version pins through save and load', async () => {
        const { service, suitesDir } = makeService();
        await service.updateSuite(suite('pins', 'Pinned', {
            collectionVersions: { content: '2.3.0' },
        }));

        expect(readSuiteJson(suitesDir, 'pins').collectionVersions).toEqual({ content: '2.3.0' });

        service.loadSuites();
        const loaded = await service.getSuite('pins');
        expect(loaded!.collectionVersions).toEqual({ content: '2.3.0' });
    });

    it('moves external scripts back inline when the ref is path-like', async () => {
        for (const [index, ref] of ['setup.js', 'scripts/setup.js'].entries()) {
            const { service, suitesDir } = makeService();
            const id = `pathlike-${index}`;
            fs.mkdirSync(path.join(suitesDir, id, 'scripts'), { recursive: true });
            fs.writeFileSync(path.join(suitesDir, id, 'scripts', 'setup.js'), 'let y = 2;', 'utf-8');
            fs.writeFileSync(path.join(suitesDir, id, 'suite.json'), JSON.stringify(suite(id, id, {
                nodes: [{ type: 'script', name: 'Setup', storage: 'external', scriptRef: ref }],
            })), 'utf-8');

            service.loadSuites();
            const loaded = await service.getSuite(id);
            (loaded!.nodes[0] as any).storage = 'inline';
            await service.updateSuite(loaded!);

            const saved = readSuiteJson(suitesDir, id);
            expect(saved.nodes[0]).toMatchObject({ storage: 'inline', script: 'let y = 2;' });
            expect(saved.nodes[0].scriptRef).toBeUndefined();
            expect(fs.existsSync(path.join(suitesDir, id, 'scripts', 'setup.js'))).toBe(false);
        }
    });

    it('keeps an explicitly inline script inline when its ref looks like a file', async () => {
        const { service, suitesDir } = makeService();
        const node = { type: 'script', name: 'Setup', storage: 'inline', scriptRef: 'setup.js', script: 'inline();' };
        await service.updateSuite(suite('inline-pathlike', 'Inline', { nodes: [node] }));

        expect(fs.existsSync(path.join(suitesDir, 'inline-pathlike', 'scripts', 'setup.js'))).toBe(false);
        const saved = readSuiteJson(suitesDir, 'inline-pathlike');
        expect(saved.nodes[0].script).toBe('inline();');
        expect(saved.nodes[0].storage).toBe('inline');
        expect(saved.nodes[0].scriptRef).toBeUndefined();
    });

    it('materializes ./ refs and legacy external blocks without a storage flag', () => {
        const { suitesDir } = makeService();
        const suiteDir = path.join(suitesDir, 's-dot');
        fs.mkdirSync(path.join(suiteDir, 'scripts'), { recursive: true });
        fs.mkdirSync(path.join(suiteDir, 'blocks'), { recursive: true });
        fs.writeFileSync(path.join(suiteDir, 'scripts', 'setup.js'), 'dot();', 'utf-8');
        fs.writeFileSync(path.join(suiteDir, 'blocks', 'legacy.block.json'), JSON.stringify({
            id: 'legacy', name: 'Legacy', nodes: [{ type: 'script', script: 'legacy();' }],
        }), 'utf-8');

        const resolved = materializeExternalContent([
            { type: 'script', storage: 'external', scriptRef: './scripts/setup.js' },
            { type: 'block', blockRef: 'legacy', nodes: [] },
        ], suiteDir);

        expect(resolved[0].script).toBe('dot();');
        expect(resolved[1].nodes).toHaveLength(1);
    });
});
