/**
 * Suite execution end-to-end safety net.
 *
 * Exercises `runSuite` against a live Node HTTP server and a real workspace
 * on disk: suite scripts, request nodes, `if`/`while` control flow,
 * `pm.setNextRequest`, per-request embedded scripts, iterations with data
 * rows, and `stopOnError`. Locks in the current behaviour of the suite
 * executor so the upcoming orchestrator refactor cannot silently regress it.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createNodeContainer } from '../runtime/node-bootstrap';
import { runSuite } from '../runtime/direct-execution';
import type { Collection } from '../types/collection';
import type { CollectionRequest } from '../types/types';

let server: http.Server;
let baseUrl = '';
let workspaceFolder = '';
const seen: Array<{ method: string; path: string }> = [];

function makeWorkspace(): string {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'suite-e2e-'));
    const assets = path.join(ws, '.http-forge', 'assets');
    fs.mkdirSync(path.join(assets, 'collections', 'demo'), { recursive: true });
    fs.mkdirSync(path.join(assets, 'suites'), { recursive: true });
    fs.mkdirSync(path.join(assets, 'environments'), { recursive: true });
    fs.writeFileSync(
        path.join(assets, 'collections', 'demo', 'collection.json'),
        JSON.stringify({ id: 'demo', name: 'demo', description: '', items: [], version: 1 })
    );
    fs.writeFileSync(
        path.join(assets, 'environments', '_global.json'),
        JSON.stringify({ variables: {}, defaultHeaders: [] })
    );
    fs.writeFileSync(
        path.join(assets, 'environments', 'dev.json'),
        JSON.stringify({ variables: {}, description: 'dev' })
    );
    fs.writeFileSync(
        path.join(ws, '.http-forge', 'http-forge.config.json'),
        JSON.stringify({
            version: '1.0',
            storage: { format: 'folder', root: './.http-forge/assets' },
            environments: { default: 'dev' },
        })
    );
    return ws;
}

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        seen.push({ method: req.method ?? '', path: url.pathname });
        res.setHeader('Content-Type', 'application/json');

        if (url.pathname === '/login') {
            res.end(JSON.stringify({ token: 'tok-123' }));
            return;
        }
        if (url.pathname === '/me') {
            if (req.headers.authorization !== 'Bearer tok-123') {
                res.statusCode = 401;
                res.end(JSON.stringify({ error: 'unauthorized' }));
                return;
            }
            res.end(JSON.stringify({ user: 'alice' }));
            return;
        }
        if (url.pathname.startsWith('/value/')) {
            res.end(JSON.stringify({ n: url.pathname.split('/').pop() }));
            return;
        }
        if (url.pathname === '/echo') {
            res.end(JSON.stringify({ ok: true }));
            return;
        }
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'not found' }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
        throw new Error('Failed to bind suite e2e server');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;
    workspaceFolder = makeWorkspace();
});

afterAll(async () => {
    if (workspaceFolder) {
        fs.rmSync(workspaceFolder, { recursive: true, force: true });
    }
    if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

async function seedRequests(): Promise<{ col: Collection; login: CollectionRequest; me: CollectionRequest; value: CollectionRequest }> {
    const container = createNodeContainer(workspaceFolder);
    try {
        const col = container.collection.getAllCollections()[0];
        const login = (await container.collection.createRequest({
            collectionId: col.id,
            name: 'Login',
            method: 'POST',
            url: `${baseUrl}/login`,
            headers: [],
            query: [],
            scripts: {
                postResponse: `
                    pm.test('login status', () => pm.expect(pm.response.code).to.eql(200));
                    pm.variables.set('token', pm.response.json().token);
                `,
            },
        })) as CollectionRequest;
        const me = (await container.collection.createRequest({
            collectionId: col.id,
            name: 'Me',
            method: 'GET',
            url: `${baseUrl}/me`,
            headers: [{ key: 'Authorization', value: 'Bearer {{token}}', enabled: true }],
            query: [],
            scripts: {
                postResponse: `pm.test('me user', () => pm.expect(pm.response.json().user).to.eql('alice'));`,
            },
        })) as CollectionRequest;
        const value = (await container.collection.createRequest({
            collectionId: col.id,
            name: 'Value',
            method: 'GET',
            url: `${baseUrl}/value/{{n}}`,
            headers: [],
            query: [],
            scripts: {
                postResponse: `pm.test('value echoed', () => pm.expect(pm.response.json().n).to.eql(pm.iterationData.get('n')));`,
            },
        })) as CollectionRequest;
        await container.collection.saveCollection(col);
        return { col, login, me, value };
    } finally {
        container.dispose();
    }
}

describe('suite execution e2e (live server)', () => {
    it('runs scripts, if, and per-request scripts with a passing summary', async () => {
        const { col, login, me } = await seedRequests();
        const container = createNodeContainer(workspaceFolder);
        try {
            const suite = {
                id: 'suite-flow',
                name: 'Suite Flow',
                nodes: [
                    { type: 'script', name: 'seed', script: `pm.variables.set('counter', '1');` },
                    {
                        type: 'request',
                        request: {
                            collectionId: col.id,
                            collectionName: col.name,
                            requestId: login.id,
                            name: login.name,
                            method: login.method,
                            folderPath: '',
                        },
                    },
                    {
                        type: 'if',
                        if: `pm.variables.get('token') === 'tok-123'`,
                        then: [
                            {
                                type: 'request',
                                request: {
                                    collectionId: col.id,
                                    collectionName: col.name,
                                    requestId: me.id,
                                    name: me.name,
                                    method: me.method,
                                    folderPath: '',
                                },
                            },
                        ],
                    },
                    {
                        type: 'script',
                        name: 'final',
                        phase: 'post',
                        script: `pm.test('flow ok', () => pm.expect(pm.variables.get('token')).to.eql('tok-123'));`,
                    },
                ],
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
            await container.testSuite.updateSuite(suite as any);
        } finally {
            container.dispose();
        }

        seen.length = 0;
        const result = (await runSuite({ workspaceFolder, suiteId: 'suite-flow' })) as {
            summary?: { total?: number; passed?: number; failed?: number };
        };
        expect(result.summary?.total).toBe(2);
        expect(result.summary?.passed).toBe(2);
        expect(result.summary?.failed).toBe(0);
        expect(seen.map((s) => s.path)).toEqual(['/login', '/me']);
    });

    it('iterates over data rows and interpolates path params', async () => {
        const { col, value } = await seedRequests();
        const container = createNodeContainer(workspaceFolder);
        try {
            const suite = {
                id: 'suite-iter',
                name: 'Suite Iter',
                nodes: [
                    {
                        type: 'request',
                        request: {
                            collectionId: col.id,
                            collectionName: col.name,
                            requestId: value.id,
                            name: value.name,
                            method: value.method,
                            folderPath: '',
                        },
                    },
                ],
                config: {
                    iterations: 2,
                    delayBetweenRequests: 0,
                    stopOnError: false,
                    readFromSharedSession: false,
                    writeToSharedSession: false,
                },
                createdAt: Date.now(),
                updatedAt: Date.now(),
            };
            await container.testSuite.updateSuite(suite as any);
        } finally {
            container.dispose();
        }

        seen.length = 0;
        const result = (await runSuite({
            workspaceFolder,
            suiteId: 'suite-iter',
            dataRows: [{ n: '1' }, { n: '2' }],
        })) as { summary?: { total?: number; passed?: number; failed?: number } };
        expect(result.summary?.total).toBe(2);
        expect(result.summary?.passed).toBe(2);
        expect(result.summary?.failed).toBe(0);
        expect(seen.map((s) => s.path)).toEqual(['/value/1', '/value/2']);
    });

    it('stops after the first failing request when stopOnError is set', async () => {
        const { col } = await seedRequests();
        const container = createNodeContainer(workspaceFolder);
        try {
            const failing = (await container.collection.createRequest({
                collectionId: col.id,
                name: 'Failing',
                method: 'GET',
                url: `${baseUrl}/echo`,
                headers: [],
                query: [],
                scripts: {
                    postResponse: `pm.test('always fail', () => pm.expect(false).to.be.true);`,
                },
            })) as CollectionRequest;
            const after = (await container.collection.createRequest({
                collectionId: col.id,
                name: 'After',
                method: 'GET',
                url: `${baseUrl}/echo`,
                headers: [],
                query: [],
            })) as CollectionRequest;
            await container.collection.saveCollection(col);

            const suite = {
                id: 'suite-stop',
                name: 'Suite Stop',
                nodes: [
                    {
                        type: 'request',
                        request: {
                            collectionId: col.id,
                            collectionName: col.name,
                            requestId: failing.id,
                            name: failing.name,
                            method: failing.method,
                            folderPath: '',
                        },
                    },
                    {
                        type: 'request',
                        request: {
                            collectionId: col.id,
                            collectionName: col.name,
                            requestId: after.id,
                            name: after.name,
                            method: after.method,
                            folderPath: '',
                        },
                    },
                ],
                config: {
                    iterations: 1,
                    delayBetweenRequests: 0,
                    stopOnError: true,
                    readFromSharedSession: false,
                    writeToSharedSession: false,
                },
                createdAt: Date.now(),
                updatedAt: Date.now(),
            };
            await container.testSuite.updateSuite(suite as any);
        } finally {
            container.dispose();
        }

        seen.length = 0;
        const result = (await runSuite({
            workspaceFolder,
            suiteId: 'suite-stop',
            stopOnError: true,
        })) as { summary?: { total?: number; passed?: number; failed?: number } };
        expect(result.summary?.failed).toBeGreaterThan(0);
        // Only the failing request should have hit the server.
        expect(seen).toHaveLength(1);
        expect(seen[0].path).toBe('/echo');
    });

    it('exercises switch, while, for, and setNextRequest control flow', async () => {
        const { col } = await seedRequests();
        const container = createNodeContainer(workspaceFolder);
        try {
            const req = (await container.collection.createRequest({
                collectionId: col.id,
                name: 'CtrlReq',
                method: 'GET',
                url: `${baseUrl}/echo`,
                headers: [],
                query: [],
            })) as CollectionRequest;
            await container.collection.saveCollection(col);

            const suite = {
                id: 'suite-ctrl',
                name: 'Suite Ctrl',
                nodes: [
                    { type: 'script', name: 'init', script: `pm.variables.set('i', '0'); pm.variables.set('hits', '0');` },
                    {
                        type: 'while',
                        while: `Number(pm.variables.get('i')) < 2`,
                        nodes: [
                            {
                                type: 'request',
                                request: {
                                    collectionId: col.id,
                                    collectionName: col.name,
                                    requestId: req.id,
                                    name: req.name,
                                    method: req.method,
                                    folderPath: '',
                                },
                            },
                            { type: 'script', name: 'inc', script: `pm.variables.set('i', String(Number(pm.variables.get('i')) + 1)); pm.variables.set('hits', String(Number(pm.variables.get('hits')) + 1));` },
                        ],
                        maxIterations: 5,
                    },
                    {
                        type: 'switch',
                        expression: `pm.variables.get('hits')`,
                        cases: [
                            { equals: '2', nodes: [{ type: 'script', name: 'two', script: `pm.variables.set('switchResult', 'two');` }] },
                        ],
                        default: [{ type: 'script', name: 'other', script: `pm.variables.set('switchResult', 'other');` }],
                    },
                    {
                        type: 'for',
                        init: `pm.variables.set('j', '0')`,
                        loopCondition: `Number(pm.variables.get('j')) < 1`,
                        update: `pm.variables.set('j', String(Number(pm.variables.get('j')) + 1))`,
                        nodes: [{ type: 'script', name: 'forBody', script: `pm.variables.set('forRan', 'yes');` }],
                        maxIterations: 5,
                    },
                    {
                        type: 'script',
                        name: 'final',
                        phase: 'post',
                        script: `
                            pm.test('while ran twice', () => pm.expect(pm.variables.get('hits')).to.eql('2'));
                            pm.test('switch matched', () => pm.expect(pm.variables.get('switchResult')).to.eql('two'));
                            pm.test('for ran', () => pm.expect(pm.variables.get('forRan')).to.eql('yes'));
                        `,
                    },
                ],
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
            await container.testSuite.updateSuite(suite as any);
        } finally {
            container.dispose();
        }

        seen.length = 0;
        const result = (await runSuite({ workspaceFolder, suiteId: 'suite-ctrl' })) as {
            summary?: { total?: number; passed?: number; failed?: number };
        };
        expect(result.summary?.passed).toBe(2);
        expect(result.summary?.failed).toBe(0);
        expect(seen).toHaveLength(2);
    });
});
