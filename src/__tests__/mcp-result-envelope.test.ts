import { describe, expect, it, vi } from 'vitest';
import type { Collection } from '../types/collection';
import type { McpDispatchServices, McpToolContext } from '../runtime/mcp-handlers/types';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';
import { createMcpResultEnvelope, toMcpStructuredContent, withMcpResultEnvelope } from '../runtime/mcp-result-envelope';

const REQUIRED_KEYS = [
  'status',
  'summary',
  'data',
  'artifacts',
  'warnings',
  'truncated',
  'nextActions',
] as const;

function makeCollection(): Collection {
  return {
    id: 'c1',
    name: 'Demo Collection',
    description: '',
    items: [{
      type: 'request',
      id: 'r1',
      name: 'Get User',
      method: 'GET',
      url: 'http://example.com/users/1',
      headers: [],
      query: [],
      body: null,
      scripts: {},
    }],
    version: 1,
  } as unknown as Collection;
}

function makeServices(): McpDispatchServices {
  const col = makeCollection();
  const req = col.items[0] as any;
  return {
    collection: {
      getAllCollections: () => [col],
      getCollection: () => col,
      findRequest: () => req,
      getRequestDetail: () => req,
      getCollectionVariables: () => ({}),
      getRequestScript: () => '',
      updateRequest: vi.fn(async () => undefined),
    } as unknown as McpDispatchServices['collection'],
    testSuite: {} as McpDispatchServices['testSuite'],
    environmentConfig: {} as McpDispatchServices['environmentConfig'],
    resultStorage: {} as McpDispatchServices['resultStorage'],
    workspaceFolder: undefined,
  };
}

function makeContext(tool: string, args: Record<string, unknown>): McpToolContext {
  const col = makeCollection();
  return {
    tool: tool as McpToolContext['tool'],
    args,
    services: makeServices(),
    runStore: new McpRunStore(),
    callbacks: {
      runRequest: async () => ({}),
      runFolder: async () => ({}),
      runCollection: async () => ({}),
      runSuite: async () => ({}),
    },
    collections: [col],
  };
}

describe('MCP shared result envelope', () => {
  it('preserves legacy fields and stores the full payload under data', () => {
    const payload = { collections: [{ name: 'Demo' }], total: 1 };
    const result = withMcpResultEnvelope(payload, {
      summary: 'Found 1 collection(s).',
    });

    expect(result).toMatchObject({
      collections: [{ name: 'Demo' }],
      total: 1,
      status: 'success',
      summary: 'Found 1 collection(s).',
      data: payload,
      artifacts: [],
      warnings: [],
      truncated: false,
      nextActions: [],
    });
  });

  it('uses envelope keys publicly when a field name collides and preserves the legacy value in data', () => {
    const payload = { status: 200, summary: { passed: 1 }, label: 'health' };
    const result = withMcpResultEnvelope(payload, {
      summary: 'Request finished.',
    });

    expect(result.status).toBe('success');
    expect(result.summary).toBe('Request finished.');
    expect(result.label).toBe('health');
    expect(result.data).toBe(payload);
  });

  it('creates the same required shape as the original helper', () => {
    const result = createMcpResultEnvelope({ summary: 'ok', data: { runId: 'r1' } });
    for (const key of REQUIRED_KEYS) expect(result).toHaveProperty(key);
  });

  it('wraps a representative read tool while keeping its existing fields', async () => {
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.listCollections)!;
    const result = await handler.handle({
      args: {},
      collections: [makeCollection()],
    } as never) as Record<string, unknown>;

    for (const key of REQUIRED_KEYS) expect(result).toHaveProperty(key);
    expect(result.collections).toEqual([
      { name: 'Demo Collection', id: 'c1', description: '', requestCount: 1 },
    ]);
    expect(result.status).toBe('success');
    expect(result.data).toMatchObject({ collections: [{ name: 'Demo Collection' }] });
  });

  it('wraps a representative mutation tool, preview and apply, without removing legacy fields', async () => {
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.updateRequest)!;
    const ctx = makeContext(GENERIC_TOOL_NAMES.updateRequest, {
      collection: 'Demo Collection',
      request: 'Get User',
      name: 'Get User v2',
    });
    // The preview path must not write.
    (ctx.services.collection.updateRequest as any).mockClear?.();
    const preview = await handler.handle({ ...ctx, args: { ...ctx.args, dryRun: true } }) as Record<string, unknown>;
    for (const key of REQUIRED_KEYS) expect(preview).toHaveProperty(key);
    expect(preview.dryRun).toBe(true);
    expect(preview.previewHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ctx.services.collection.updateRequest).not.toHaveBeenCalled();

    const applied = await handler.handle({ ...ctx, args: { ...ctx.args, previewHash: preview.previewHash } }) as Record<string, unknown>;
    for (const key of REQUIRED_KEYS) expect(applied).toHaveProperty(key);
    expect(applied.updated).toBe(true);
    expect(applied.request).toBe('Get User');
    expect(applied.status).toBe('success');
    expect(ctx.services.collection.updateRequest).toHaveBeenCalledTimes(1);
  });

  it('deduplicates envelope results for modern structuredContent while flat results pass through', () => {
    const full = withMcpResultEnvelope(
      { collections: [{ name: 'Demo' }] },
      { summary: 'Found 1 collection(s).' },
    );

    expect(toMcpStructuredContent(full)).toEqual({
      status: 'success',
      summary: 'Found 1 collection(s).',
      data: { collections: [{ name: 'Demo' }] },
      artifacts: [],
      warnings: [],
      truncated: false,
      nextActions: [],
    });
    expect(toMcpStructuredContent({ collection: 'Demo', folders: [] }))
      .toEqual({ collection: 'Demo', folders: [] });
    expect(toMcpStructuredContent(null)).toBeUndefined();
    expect(toMcpStructuredContent([1, 2])).toBeUndefined();
  });

  it('wraps a representative run tool and keeps the HTTP status inside data', async () => {
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.runRequest)!;
    const ctx = makeContext(GENERIC_TOOL_NAMES.runRequest, {
      collection: 'Demo Collection',
      request: 'Get User',
    });
    ctx.callbacks.runRequest = async () => ({
      request: 'Get User',
      status: 200,
      ok: true,
      allPassed: true,
    });

    const result = await handler.handle(ctx) as Record<string, unknown>;
    for (const key of REQUIRED_KEYS) expect(result).toHaveProperty(key);
    expect(result.status).toBe('success');
    expect(result.ok).toBe(true);
    expect(result.allPassed).toBe(true);
    expect(result.data).toMatchObject({ status: 200, request: 'Get User' });
  });
});
