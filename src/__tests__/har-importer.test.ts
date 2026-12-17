/**
 * HAR capture import tests — matching existing requests, history persistence,
 * host-matching environment resolution (and creation), and unmatched collection
 * creation.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { createNodeContainer } from '../runtime/node-bootstrap';
import { importHarCaptures, parseHar } from '../infrastructure/parsers';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeWorkspace(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-forge-har-import-'));
  dirs.push(dir);
  return dir;
}

function harEntry(
  method: string,
  url: string,
  options: {
    status?: number;
    contentType?: string;
    body?: string;
    responseHeaders?: Array<{ name: string; value: string }>;
    responseCookies?: Array<{ name: string; value: string }>;
  } = {},
) {
  return {
    request: {
      method,
      url,
      headers: [{ name: 'Accept', value: 'application/json' }],
      queryString: [],
      cookies: [],
    },
    response: {
      status: options.status ?? 200,
      statusText: 'OK',
      headers: options.responseHeaders ?? [{ name: 'content-type', value: options.contentType ?? 'application/json' }],
      cookies: options.responseCookies ?? [],
      content: {
        mimeType: options.contentType ?? 'application/json',
        text: options.body ?? '{"ok":true}',
      },
    },
    time: 42,
  };
}

function har(entries: unknown[]) {
  return { log: { version: '1.2', entries } };
}

async function seedExistingRequest(
  container: ReturnType<typeof createNodeContainer>,
  name: string,
  method: string,
  url: string,
  params?: Record<string, any>,
): Promise<{ collectionId: string; requestId: string }> {
  const collection = await container.collection.createCollection(name);
  const request = await container.collection.createRequest({
    collectionId: collection.id,
    name: `${method} ${url}`,
    method,
    url,
    ...(params ? { params } : {}),
  });
  return { collectionId: collection.id, requestId: request.id };
}

async function seedEnvironment(
  container: ReturnType<typeof createNodeContainer>,
  name: string,
  variables: Record<string, string>,
): Promise<void> {
  await container.environmentConfig.createEnvironment(name);
  const shared = container.environmentConfig.getSharedConfig()!;
  shared.environments[name].variables = variables;
  container.environmentConfig.saveSharedConfig(shared);
}

describe('importHarCaptures', () => {
  it('records matched captures as history under the host-matching environment', async () => {
    const workspace = makeWorkspace();
    const container = createNodeContainer(workspace);
    try {
      await seedEnvironment(container, 'dev', { baseUrl: 'https://api.example.com' });
      const existing = await seedExistingRequest(
        container,
        'Pets',
        'GET',
        '{{baseUrl}}/:version/pets/:id',
        {
          version: { value: '{{version}}', enum: ['v1'] },
          id: { value: '{{id}}' },
        },
      );

      const entries = [
        harEntry('GET', 'https://api.example.com/v1/pets/42', {
          responseHeaders: [{ name: 'content-type', value: 'application/json' }],
          responseCookies: [{ name: 'session', value: 'abc' }],
          body: '{"id":42}',
        }),
        harEntry('GET', 'https://other.example.com/health'),
      ];

      const { requests } = parseHar(har(entries));
      const result = await importHarCaptures(
        {
          collection: container.collection,
          environmentConfig: container.environmentConfig,
          requestHistory: container.requestHistory,
        },
        requests,
        { collectionName: 'Unmatched Capture' },
      );

      expect(result.matchedCount).toBe(1);
      expect(result.matched[0]).toMatchObject({
        collectionId: existing.collectionId,
        requestId: existing.requestId,
        environment: 'dev',
      });
      expect(result.environmentsCreated).toEqual([]);

      const history = container.requestHistory.loadHistory(
        'dev',
        existing.collectionId,
        existing.requestId,
      );
      expect(history).not.toBeNull();
      expect(history!.requests).toHaveLength(1);
      expect(history!.requests[0].sentRequest.url).toBe('https://api.example.com/v1/pets/42');
      expect(history!.requests[0].response.status).toBe(200);
      expect(history!.requests[0].originalConfig?.path).toBe('{{baseUrl}}/:version/pets/:id');

      const full = container.requestHistory.loadFullResponse(
        'dev',
        existing.collectionId,
        existing.requestId,
        history!.requests[0].id,
      );
      expect(full).not.toBeNull();
      expect(full!.body).toEqual({ id: 42 });
      expect(full!.cookies).toEqual([{ name: 'session', value: 'abc' }]);

      expect(result.collection).not.toBeNull();
      expect(result.collection!.name).toBe('Unmatched Capture');
      expect(result.createdRequestCount).toBe(1);
      const unmatchedFolder = result.collection!.items[0] as any;
      expect(unmatchedFolder.name).toBe('other.example.com');
      expect(unmatchedFolder.items[0].url).toBe('https://other.example.com/health');
    } finally {
      container.dispose();
    }
  });

  it('creates a new environment when no existing environment host matches', async () => {
    const workspace = makeWorkspace();
    const container = createNodeContainer(workspace);
    try {
      await seedEnvironment(container, 'dev', { baseUrl: 'https://api.example.com' });
      const existing = await seedExistingRequest(
        container,
        'Pets',
        'GET',
        '{{baseUrl}}/v1/pets/:id',
      );

      const { requests } = parseHar(har([
        harEntry('GET', 'https://staging.example.com/v1/pets/7'),
      ]));
      const result = await importHarCaptures(
        {
          collection: container.collection,
          environmentConfig: container.environmentConfig,
          requestHistory: container.requestHistory,
        },
        requests,
      );

      expect(result.matchedCount).toBe(1);
      expect(result.environmentsCreated).toEqual(['staging.example.com']);
      expect(result.matched[0].environment).toBe('staging.example.com');
      expect(result.collection).toBeNull();

      const shared = container.environmentConfig.getSharedConfig()!;
      expect(shared.environments['staging.example.com'].variables?.baseUrl).toBe(
        'https://staging.example.com',
      );
      const history = container.requestHistory.loadHistory(
        'staging.example.com',
        existing.collectionId,
        existing.requestId,
      );
      expect(history?.requests).toHaveLength(1);
    } finally {
      container.dispose();
    }
  });

  it('respects path parameter constraints and leaves non-matching captures in the collection', async () => {
    const workspace = makeWorkspace();
    const container = createNodeContainer(workspace);
    try {
      await seedEnvironment(container, 'dev', { baseUrl: 'https://api.example.com' });
      const existing = await seedExistingRequest(
        container,
        'V1',
        'GET',
        '{{baseUrl}}/:version/pets',
        { version: { value: '{{version}}', enum: ['v1'] } },
      );

      const { requests } = parseHar(har([
        harEntry('GET', 'https://api.example.com/v2/pets'),
      ]));
      const result = await importHarCaptures(
        {
          collection: container.collection,
          environmentConfig: container.environmentConfig,
          requestHistory: container.requestHistory,
        },
        requests,
        { groupByHost: false },
      );

      expect(result.matchedCount).toBe(0);
      expect(result.collection).not.toBeNull();
      expect(result.collection!.items[0].type).toBe('request');
      expect(container.requestHistory.loadHistory('dev', existing.collectionId, existing.requestId)).toBeNull();
    } finally {
      container.dispose();
    }
  });
});
