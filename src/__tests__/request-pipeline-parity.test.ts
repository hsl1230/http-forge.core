/**
 * Request pipeline parity — end-to-end safety net for consolidating
 * `RequestExecutor` (legacy single-request facade) and
 * `CollectionRequestExecutor` (collection/suite runner).
 *
 * Both pipelines are exercised against a live Node HTTP server with the same
 * logical request: environment interpolation, collection → folder → request
 * pre-request scripts, request-level `pm.request` mutation, and post-response
 * assertions. The test compares observable behaviour (wire request, assertion
 * outcomes, console output, local variables), not implementation details.
 *
 * Known divergences intentionally NOT asserted here:
 * - `RequestExecutor` runs post-response scripts collection → folder → request,
 *   while `CollectionRequestExecutor` runs request → folder → collection
 *   (Postman order). See `docs/developer/TECH-DEBT.md` item #1. This test
 *   compares the assertion/console *sets*, not their order.
 * - `RequestExecutor` does not interpolate `{{var}}` values supplied through
 *   the `query` array (the legacy URL builder URL-encodes the braces before
 *   interpolation). The parity request therefore uses a static query value and
 *   exercises interpolation through headers/body, which both pipelines handle.
 */

import * as fs from 'fs';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ServiceContainer } from '../di/service-container';
import { CollectionRequestExecutor } from '../infrastructure/execution/collection-request-executor';
import { RequestExecutor } from '../infrastructure/execution/request-executor';
import { ForgeEnv } from '../infrastructure/environment/forge-env';
import { RequestPreprocessor } from '../infrastructure/http/request-preprocessor';
import { createNodeContainer } from '../runtime/node-bootstrap';
import type {
    CollectionScripts,
    ExecutionRequest,
    UnifiedCollection,
    UnifiedFolder,
    UnifiedRequest,
} from '../types/types';

interface ObservedRequest {
    method: string;
    path: string;
    query: Record<string, string>;
    headers: http.IncomingHttpHeaders;
    body: string;
}

let server: http.Server;
let baseUrl = '';
let workspaceFolder = '';
let container: ServiceContainer;
const observed: ObservedRequest[] = [];

const collectionScripts: CollectionScripts = {
    preRequest: `pm.variables.set('preOrder', 'collection');`,
    postResponse: `
        pm.test('collection post', () => pm.expect(pm.response.code).to.eql(200));
        console.log('collection-post');
    `,
};

const folderScripts: CollectionScripts = {
    preRequest: `pm.variables.set('preOrder', pm.variables.get('preOrder') + '-folder');`,
    postResponse: `
        pm.test('folder post', () => pm.expect(pm.response.code).to.eql(200));
        console.log('folder-post');
    `,
};

const requestScripts: CollectionScripts = {
    preRequest: `
        pm.variables.set('preOrder', pm.variables.get('preOrder') + '-request');
        pm.variables.set('token', 'abc');
        pm.request.headers.add({ key: 'X-Pre', value: 'request' });
    `,
    postResponse: `
        pm.test('request post', () => {
            pm.expect(pm.response.code).to.eql(200);
            pm.expect(pm.response.json().ok).to.eql(true);
            pm.expect(pm.variables.get('token')).to.eql('abc');
        });
        console.log('request-post');
    `,
};

const REQUEST_ID = 'parity-request';

function buildUnifiedRequest(): UnifiedRequest {
    return {
        type: 'request',
        id: REQUEST_ID,
        name: 'Parity Request',
        method: 'POST',
        url: `${baseUrl}/echo`,
        headers: [
            { key: 'Content-Type', value: 'application/json', enabled: true },
            { key: 'X-Static', value: 'static', enabled: true },
        ],
        query: [{ key: 'q', value: 'static', enabled: true }],
        body: { type: 'raw', format: 'json', content: '{"who":"{{who}}"}' },
        scripts: requestScripts,
        settings: {},
    };
}

function buildExecutionRequest(): ExecutionRequest {
    return {
        id: REQUEST_ID,
        name: 'Parity Request',
        method: 'POST',
        url: `${baseUrl}/echo`,
        headers: {
            'Content-Type': 'application/json',
            'X-Static': 'static',
        },
        query: { q: 'static' },
        body: { type: 'raw', format: 'json', content: '{"who":"{{who}}"}' },
        scripts: requestScripts,
        settings: {},
    };
}

function buildCollection(): UnifiedCollection {
    const request = buildUnifiedRequest();
    const folder: UnifiedFolder = {
        type: 'folder',
        id: 'parity-folder',
        name: 'Parity Folder',
        scripts: folderScripts,
        items: [request],
    };
    return {
        id: 'parity-collection',
        name: 'Parity Collection',
        variables: {},
        scripts: collectionScripts,
        items: [folder],
    };
}

function assertionNames(assertions: Array<{ name: string }> | undefined): string[] {
    return (assertions ?? []).map((a) => a.name).sort();
}

function selectedHeaders(headers: http.IncomingHttpHeaders): Record<string, string | undefined> {
    return {
        'content-type': headers['content-type'] as string | undefined,
        'x-static': headers['x-static'] as string | undefined,
        'x-pre': headers['x-pre'] as string | undefined,
    };
}

beforeAll(async () => {
    server = http.createServer((req, res) => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        const chunks: Buffer[] = [];
        req.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        req.on('end', () => {
            observed.push({
                method: req.method ?? '',
                path: url.pathname,
                query: Object.fromEntries(url.searchParams),
                headers: req.headers,
                body: Buffer.concat(chunks).toString('utf8'),
            });
            res.statusCode = 200;
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ ok: true }));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') {
        throw new Error('Failed to bind parity test server');
    }
    baseUrl = `http://127.0.0.1:${address.port}`;

    workspaceFolder = fs.mkdtempSync(path.join(os.tmpdir(), 'pipeline-parity-'));
    const assets = path.join(workspaceFolder, '.http-forge', 'assets');
    fs.mkdirSync(path.join(assets, 'collections'), { recursive: true });
    fs.mkdirSync(path.join(assets, 'environments'), { recursive: true });
    fs.mkdirSync(path.join(assets, 'suites'), { recursive: true });
    fs.writeFileSync(
        path.join(assets, 'environments', 'dev.json'),
        JSON.stringify({ variables: { who: 'env' }, description: 'dev' }),
        'utf8'
    );
    fs.writeFileSync(
        path.join(assets, 'environments', '_global.json'),
        JSON.stringify({ variables: {}, defaultHeaders: [] }),
        'utf8'
    );
    fs.writeFileSync(
        path.join(workspaceFolder, '.http-forge', 'http-forge.config.json'),
        JSON.stringify({
            version: '1.0',
            storage: { format: 'folder', root: './.http-forge/assets' },
            environments: { default: 'dev' },
        }),
        'utf8'
    );

    container = createNodeContainer(workspaceFolder);
});

afterAll(async () => {
    container?.dispose();
    if (workspaceFolder) {
        fs.rmSync(workspaceFolder, { recursive: true, force: true });
    }
    if (server) {
        await new Promise<void>((resolve) => server.close(() => resolve()));
    }
});

describe('request pipeline parity (live server)', () => {
    it('sends the same interpolated request and runs the same script contract', async () => {
        const collection = buildCollection();

        const singleExecutor = new RequestExecutor(
            container.httpClient,
            ForgeEnv.create({ who: 'env' }),
            container.persistentCookieJar,
            new RequestPreprocessor(),
            { scriptExecutor: container.scriptExecutor }
        );
        const singleResult = await singleExecutor.execute(buildUnifiedRequest(), collection, {
            additionalVariables: {},
        });

        const streamedConsole: string[] = [];
        const collectionExecutor = new CollectionRequestExecutor(
            container.httpRequest,
            container.scriptExecutor,
            container.environmentConfig,
            container.requestPreparer,
            'dev',
            container.persistentCookieJar,
            collectionScripts,
            folderScripts,
            (messages) => streamedConsole.push(...messages)
        );
        const collectionResult = await collectionExecutor.execute(buildExecutionRequest(), {});

        // The live server must have seen exactly the two executions.
        expect(observed).toHaveLength(2);
        const [singleWire, collectionWire] = observed;

        // Wire-level parity: same method/path/query/body and the headers both
        // pipelines are responsible for (static header, interpolated env, and
        // the header added by the pre-request script).
        expect(singleWire.method).toBe('POST');
        expect(collectionWire.method).toBe(singleWire.method);
        expect(collectionWire.path).toBe(singleWire.path);
        expect(collectionWire.query).toEqual(singleWire.query);
        expect(collectionWire.query).toEqual({ q: 'static' });
        expect(collectionWire.body).toBe(singleWire.body);
        expect(JSON.parse(collectionWire.body)).toEqual({ who: 'env' });
        expect(selectedHeaders(collectionWire.headers)).toEqual(selectedHeaders(singleWire.headers));
        expect(selectedHeaders(collectionWire.headers)).toEqual({
            'content-type': 'application/json',
            'x-static': 'static',
            'x-pre': 'request',
        });

        // Pre-request order is collection → folder → request in both pipelines.
        expect(singleResult.variables.local.preOrder).toBe('collection-folder-request');
        expect(collectionResult.modifiedVariables?.preOrder).toBe('collection-folder-request');

        // Both pipelines run every collection/folder/request assertion and keep
        // the pre-request variable visible to the post-response script.
        expect(singleResult.response.status).toBe(200);
        expect(collectionResult.response.status).toBe(200);
        expect(assertionNames(singleResult.postResponseResult?.assertions)).toEqual([
            'collection post',
            'folder post',
            'request post',
        ]);
        expect(assertionNames(collectionResult.assertions)).toEqual([
            'collection post',
            'folder post',
            'request post',
        ]);
        expect(singleResult.postResponseResult?.assertions?.every((a) => a.passed)).toBe(true);
        expect(collectionResult.assertions.every((a) => a.passed)).toBe(true);
        expect(collectionResult.passed).toBe(true);

        // Console output parity (order is intentionally not compared — post
        // order is the known divergence documented at the top of this file).
        const singleConsole = [
            ...(singleResult.preRequestResult?.consoleOutput ?? []),
            ...(singleResult.postResponseResult?.consoleOutput ?? []),
        ];
        expect(singleConsole.sort()).toEqual(['[log] collection-post', '[log] folder-post', '[log] request-post']);
        expect(streamedConsole.sort()).toEqual(['[log] collection-post', '[log] folder-post', '[log] request-post']);
    });
});
