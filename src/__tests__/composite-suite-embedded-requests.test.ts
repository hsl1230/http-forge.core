import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildCompositeSuite } from '../infrastructure/test-suite/external-content';

function writeEmbeddedRequest(
    suiteDir: string,
    slug: string,
    request: Record<string, unknown>,
    scripts: { pre?: string; post?: string } = {}
): void {
    const requestDir = path.join(suiteDir, slug);
    fs.mkdirSync(path.join(requestDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(requestDir, 'request.json'), JSON.stringify(request, null, 2));
    if (scripts.pre !== undefined) {
        fs.writeFileSync(path.join(requestDir, 'scripts', 'pre-request.js'), scripts.pre);
    }
    if (scripts.post !== undefined) {
        fs.writeFileSync(path.join(requestDir, 'scripts', 'post-response.js'), scripts.post);
    }
}

function collectRequestNodes(nodes: any[]): any[] {
    const found: any[] = [];
    const visit = (list: any[]) => {
        for (const node of list || []) {
            if (!node || typeof node !== 'object') continue;
            if (node.type === 'request') {
                found.push(node);
                continue;
            }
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

function createSuite(id: string, nodes: any[]) {
    return {
        id,
        name: id,
        nodes,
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
    };
}

describe('buildCompositeSuite embedded requests', () => {
    const workspaces: string[] = [];

    afterEach(() => {
        for (const workspace of workspaces) {
            fs.rmSync(workspace, { recursive: true, force: true });
        }
        workspaces.length = 0;
    });

    it('attaches each suite request node embedded copy and its scripts', () => {
        const suitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-composite-embedded-'));
        workspaces.push(suitesDir);

        const suiteA = createSuite('suite-a', [
            {
                type: 'request',
                request: {
                    slug: 'login',
                    collectionId: 'col-1',
                    collectionName: 'Collection',
                    requestId: 'req-a',
                    name: 'Login',
                    method: 'POST',
                    folderPath: '',
                },
            },
        ]);
        const suiteB = createSuite('suite-b', [
            {
                type: 'request',
                request: {
                    slug: 'logout',
                    collectionId: 'col-1',
                    collectionName: 'Collection',
                    requestId: 'req-b',
                    name: 'Logout',
                    method: 'POST',
                    folderPath: '',
                },
            },
        ]);

        writeEmbeddedRequest(
            path.join(suitesDir, 'suite-a'),
            'login',
            { id: 'req-a', name: 'Login', method: 'POST', url: 'http://embedded/a' },
            { pre: `pm.variables.set('source', 'a');`, post: `pm.test('a', () => {});` }
        );
        writeEmbeddedRequest(
            path.join(suitesDir, 'suite-b'),
            'logout',
            { id: 'req-b', name: 'Logout', method: 'POST', url: 'http://embedded/b' }
        );

        const composite = buildCompositeSuite([suiteA, suiteB], 'Composite', suitesDir);
        const requestNodes = collectRequestNodes(composite.nodes as any[]);

        expect(requestNodes).toHaveLength(2);
        expect(requestNodes[0].embeddedRequest).toMatchObject({
            url: 'http://embedded/a',
            scripts: {
                preRequest: `pm.variables.set('source', 'a');`,
                postResponse: `pm.test('a', () => {});`,
            },
        });
        expect(requestNodes[1].embeddedRequest).toMatchObject({ url: 'http://embedded/b' });

        // The source suites must not be mutated by the composite builder.
        expect((suiteA.nodes[0] as any).embeddedRequest).toBeUndefined();
        expect((suiteB.nodes[0] as any).embeddedRequest).toBeUndefined();
    });

    it('attaches embedded copies for request nodes inside external blocks', () => {
        const suitesDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-composite-block-'));
        workspaces.push(suitesDir);

        const suite = createSuite('suite-block', [
            { type: 'block', name: 'Setup', storage: 'external', blockRef: 'blocks/setup.block.json' },
        ]);
        const suiteDir = path.join(suitesDir, 'suite-block');
        fs.mkdirSync(path.join(suiteDir, 'blocks'), { recursive: true });
        fs.writeFileSync(
            path.join(suiteDir, 'blocks', 'setup.block.json'),
            JSON.stringify({
                id: 'setup',
                name: 'Setup',
                nodes: [
                    {
                        type: 'request',
                        request: {
                            slug: 'login',
                            collectionId: 'col-1',
                            collectionName: 'Collection',
                            requestId: 'req-a',
                            name: 'Login',
                            method: 'POST',
                            folderPath: '',
                        },
                    },
                ],
            })
        );
        writeEmbeddedRequest(
            suiteDir,
            'login',
            { id: 'req-a', name: 'Login', method: 'POST', url: 'http://embedded/block' }
        );

        const composite = buildCompositeSuite([suite], 'Composite', suitesDir);
        const requestNodes = collectRequestNodes(composite.nodes as any[]);

        expect(requestNodes).toHaveLength(1);
        expect(requestNodes[0].embeddedRequest).toMatchObject({ url: 'http://embedded/block' });
    });
});
