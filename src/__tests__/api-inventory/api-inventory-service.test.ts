import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApiInventoryService } from '../../infrastructure/api-inventory/api-inventory-service';
import { CollectionInventoryAdapter } from '../../infrastructure/api-inventory/collection-inventory-adapter';
import { CurlInventoryAdapter } from '../../infrastructure/api-inventory/curl-inventory-adapter';
import { GraphQLInventoryAdapter } from '../../infrastructure/api-inventory/graphql-inventory-adapter';
import { HarInventoryAdapter } from '../../infrastructure/api-inventory/har-inventory-adapter';
import { extractGraphQLOperations } from '../../infrastructure/graphql/graphql-schema-service';
import { ManualInventoryAdapter } from '../../infrastructure/api-inventory/manual-inventory-adapter';
import { SourceCodeInventoryAdapter } from '../../infrastructure/api-inventory/source-code-inventory-adapter';
import { normalizeInventoryPath } from '../../infrastructure/api-inventory/helpers';
import type { ApiInventoryAdapter, ApiInventoryInput } from '../../infrastructure/api-inventory/types';
import type { IApiDiscoveryService } from '../../infrastructure/api-discovery/api-discovery-service';
import type { DiscoveredApi, DiscoveryResult } from '../../infrastructure/api-discovery/types';
import type { Collection } from '../../types/collection';

function endpoint(overrides: Partial<DiscoveredApi> = {}): DiscoveredApi {
  return {
    id: 'ep-1',
    framework: 'unknown',
    method: 'GET',
    pathExpression: '/users',
    resolvedPath: '/users',
    source: { filePath: 'source.ts', line: 1 },
    confidence: 'high',
    ...overrides,
  };
}

function collection(overrides: Partial<Collection> = {}): Collection {
  return {
    id: 'col-1',
    name: 'Test collection',
    items: [
      {
        type: 'request',
        id: 'req-1',
        name: 'Get user',
        method: 'GET',
        url: 'https://api.example.com/users/:id?include=profile',
      },
    ],
    ...overrides,
  };
}

describe('normalizeInventoryPath', () => {
  it('normalizes full URLs, query strings, and path parameters', () => {
    expect(normalizeInventoryPath('https://api.example.com/users/:id?x=1#frag')).toBe('/users/{id}');
  });

  it('strips a leading base-url variable', () => {
    expect(normalizeInventoryPath('{{baseUrl}}/orders/:orderId')).toBe('/orders/{orderId}');
  });

  it('keeps root paths stable', () => {
    expect(normalizeInventoryPath('https://api.example.com/')).toBe('/');
  });
});

describe('CollectionInventoryAdapter', () => {
  it('converts a collection request into an inventory endpoint with source metadata', async () => {
    const adapter = new CollectionInventoryAdapter();
    const result = await adapter.load({ kind: 'collection', collection: collection() });

    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0]).toMatchObject({
      method: 'GET',
      pathExpression: '/users/{id}',
      resolvedPath: '/users/{id}',
      sourceKind: 'manual',
      sourceRef: { kind: 'manual', uri: 'col-1' },
    });
  });

  it('preserves an explicit source reference', async () => {
    const adapter = new CollectionInventoryAdapter();
    const result = await adapter.load({
      kind: 'collection',
      collection: collection(),
      sourceRef: { kind: 'openapi', uri: 'openapi.yaml' },
    });

    expect(result.endpoints[0].sourceKind).toBe('openapi');
    expect(result.endpoints[0].sourceRef).toEqual({ kind: 'openapi', uri: 'openapi.yaml' });
  });
});

describe('ApiInventoryService', () => {
  it('merges duplicate endpoints, preserves provenance, and sorts deterministically', async () => {
    const service = new ApiInventoryService({
      adapters: [new ManualInventoryAdapter()],
    });

    const result = await service.build({
      sources: [
        {
          kind: 'manual',
          sourceRef: { kind: 'openapi', uri: 'openapi.yaml' },
          endpoints: [
            endpoint({ id: 'get-medium', confidence: 'medium', method: 'GET', pathExpression: '/users' }),
            endpoint({ id: 'post', confidence: 'high', method: 'POST', pathExpression: '/users' }),
          ],
        },
        {
          kind: 'manual',
          sourceRef: { kind: 'har', uri: 'capture.har' },
          endpoints: [
            endpoint({ id: 'get-high', confidence: 'high', method: 'GET', pathExpression: '/users' }),
          ],
        },
      ],
    });

    expect(result.endpoints).toHaveLength(2);
    expect(result.endpoints[0]).toMatchObject({ method: 'GET', pathExpression: '/users', confidence: 'high' });
    expect(result.endpoints[0].sourceKind).toBe('har');
    expect(result.endpoints[0].sourceRefs?.map((ref) => ref.uri).sort()).toEqual([
      'capture.har',
      'openapi.yaml',
    ]);
    expect(result.endpoints[1].method).toBe('POST');
    expect(result.sources.map((source) => source.uri).sort()).toEqual(['capture.har', 'openapi.yaml']);
  });

  it('reports an unsupported source kind as a warning instead of throwing', async () => {
    const service = new ApiInventoryService();
    const result = await service.build({
      kind: 'collection',
      collection: collection(),
    } as ApiInventoryInput);

    expect(result.endpoints).toEqual([]);
    expect(result.warnings[0]).toMatchObject({ code: 'inventory-adapter-not-found' });
  });

  it('turns adapter failures into warnings', async () => {
    const failing: ApiInventoryAdapter = {
      id: 'failing',
      kind: 'manual',
      supports: () => true,
      load: async () => {
        throw new Error('boom');
      },
    };
    const service = new ApiInventoryService({ adapters: [failing] });
    const result = await service.build({
      kind: 'manual',
      endpoints: [endpoint()],
    });

    expect(result.endpoints).toEqual([]);
    expect(result.warnings[0]).toMatchObject({
      code: 'inventory-adapter-failed',
      message: expect.stringContaining('boom'),
    });
  });
});

describe('HarInventoryAdapter', () => {
  it('converts a HAR capture into inventory endpoints and omits sensitive headers', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'http-forge-har-'));
    const filePath = path.join(dir, 'capture.har');
    fs.writeFileSync(filePath, JSON.stringify({
      log: {
        version: '1.2',
        entries: [
          {
            request: {
              method: 'GET',
              url: 'https://api.example.com/users/42?include=profile',
              headers: [
                { name: 'Authorization', value: 'Bearer secret' },
                { name: 'Accept', value: 'application/json' },
              ],
              queryString: [{ name: 'include', value: 'profile' }],
            },
            response: { status: 200 },
          },
        ],
      },
    }));

    try {
      const adapter = new HarInventoryAdapter();
      const result = await adapter.load({ kind: 'har', filePath });

      expect(result.endpoints).toHaveLength(1);
      expect(result.endpoints[0]).toMatchObject({
        method: 'GET',
        pathExpression: '/users/42',
        sourceKind: 'har',
        confidence: 'medium',
      });
      expect(result.endpoints[0].params?.map((param) => param.name)).toEqual(['include', 'Accept']);
      expect(result.endpoints[0].sourceRef).toEqual({ kind: 'har', uri: filePath, label: undefined });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('CurlInventoryAdapter', () => {
  it('converts a cURL command into an inventory endpoint', async () => {
    const adapter = new CurlInventoryAdapter();
    const result = await adapter.load({
      kind: 'curl',
      command: `curl -X POST https://api.example.com/pets -H "Content-Type: application/json" -d '{"name":"Fido"}'`,
    });

    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0]).toMatchObject({
      method: 'POST',
      pathExpression: '/pets',
      sourceKind: 'curl',
      requestBody: { type: 'json', example: { name: 'Fido' } },
    });
  });
});

describe('GraphQLInventoryAdapter', () => {
  const document = [
    'query GetUser { user { id } }',
    'mutation UpdateUser { updateUser { id } }',
  ].join('\n');

  it('turns each operation into a POST endpoint with operation tags', async () => {
    const adapter = new GraphQLInventoryAdapter({ extractOperations: extractGraphQLOperations });
    const result = await adapter.load({
      kind: 'graphql',
      document,
      endpointUrl: 'https://api.example.com/graphql',
    });

    expect(result.endpoints).toHaveLength(2);
    expect(result.endpoints[0]).toMatchObject({
      method: 'POST',
      pathExpression: '/graphql',
      sourceKind: 'graphql',
      confidence: 'high',
      source: { line: 1, symbolName: 'GetUser' },
    });
    expect(result.endpoints[0].tags).toEqual(expect.arrayContaining(['graphql', 'operation:GetUser', 'type:query']));
    expect(result.endpoints[1].tags).toEqual(expect.arrayContaining(['operation:UpdateUser', 'type:mutation']));
  });

  it('keeps GraphQL operations distinct after inventory merge', async () => {
    const adapter = new GraphQLInventoryAdapter({ extractOperations: extractGraphQLOperations });
    const service = new ApiInventoryService({ adapters: [adapter] });
    const inventory = await service.build({
      kind: 'graphql',
      document,
      endpointUrl: 'https://api.example.com/graphql',
    });

    expect(inventory.endpoints).toHaveLength(2);
    expect(inventory.endpoints.map((endpoint) => endpoint.tags?.find((tag) => tag.startsWith('operation:')))).toEqual([
      'operation:GetUser',
      'operation:UpdateUser',
    ]);
  });

  it('filters to one operation by name', async () => {
    const adapter = new GraphQLInventoryAdapter({ extractOperations: extractGraphQLOperations });
    const result = await adapter.load({ kind: 'graphql', document, operationName: 'UpdateUser' });
    expect(result.endpoints).toHaveLength(1);
    expect(result.endpoints[0].source.symbolName).toBe('UpdateUser');
  });

  it('warns when the document has no operations', async () => {
    const adapter = new GraphQLInventoryAdapter({ extractOperations: extractGraphQLOperations });
    const result = await adapter.load({ kind: 'graphql', document: '# just a comment' });
    expect(result.endpoints).toEqual([]);
    expect(result.warnings[0]).toMatchObject({ code: 'graphql-no-operations' });
  });
});

describe('SourceCodeInventoryAdapter', () => {
  it('stamps source-code provenance on discovery results', async () => {
    const discoveryResult: DiscoveryResult = {
      endpoints: [endpoint({ pathExpression: '/health', resolvedPath: '/health' })],
      warnings: [],
      stats: {
        frameworksDetected: ['express'],
        providersRun: ['express'],
        endpointCount: 1,
        unresolvedEndpointCount: 0,
        scanDurationMs: 1,
      },
    };
    const discovery = {
      discover: async () => discoveryResult,
      getIndex: () => undefined,
      getEndpoint: () => undefined,
      invalidate: () => undefined,
      persistIndex: async () => undefined,
    } as IApiDiscoveryService;

    const adapter = new SourceCodeInventoryAdapter(discovery);
    const result = await adapter.load({ kind: 'source-code', workspaceFolder: '/repo' });

    expect(result.endpoints[0].sourceKind).toBe('source-code');
    expect(result.endpoints[0].sourceRef).toEqual({ kind: 'source-code', uri: '/repo' });
    expect(result.metadata.sourceRef).toEqual({ kind: 'source-code', uri: '/repo' });
  });
});
