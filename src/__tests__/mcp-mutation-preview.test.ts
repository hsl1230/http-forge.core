import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Collection } from '../types/collection';
import type { McpDispatchServices, McpToolContext } from '../runtime/mcp-handlers/types';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';
import { FileMcpMutationAuditLog } from '../runtime/mcp-mutation-audit-log';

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

type AuditEvent = Parameters<FileMcpMutationAuditLog['append']>[0];

function makeContext(tool: string, args: Record<string, unknown>): {
  ctx: McpToolContext;
  events: AuditEvent[];
  col: Collection;
} {
  const col = makeCollection();
  const req = col.items[0] as any;
  const events: AuditEvent[] = [];
  const services: McpDispatchServices = {
    collection: {
      getAllCollections: () => [col],
      getCollection: () => col,
      findRequest: () => req,
      getRequestDetail: () => req,
      getCollectionVariables: () => ({}),
      getRequestScript: () => '',
      updateRequest: vi.fn(async () => undefined),
      deleteRequest: vi.fn(async () => undefined),
    } as unknown as McpDispatchServices['collection'],
    testSuite: {} as McpDispatchServices['testSuite'],
    environmentConfig: {} as McpDispatchServices['environmentConfig'],
    resultStorage: {} as McpDispatchServices['resultStorage'],
    workspaceFolder: undefined,
    mcpMutationAuditLog: {
      append: async (event) => { events.push(event); },
    },
  };
  return {
    col,
    events,
    ctx: {
      tool: tool as McpToolContext['tool'],
      args,
      services,
      runStore: new McpRunStore(),
      callbacks: {
        runRequest: async () => ({}),
        runFolder: async () => ({}),
        runCollection: async () => ({}),
        runSuite: async () => ({}),
      },
      collections: [col],
    },
  };
}

describe('MCP mutation preview/apply contract', () => {
  it('previews a mutation without persisting or auditing, then applies it with a matching previewHash', async () => {
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.updateRequest)!;
    const { ctx, events } = makeContext(GENERIC_TOOL_NAMES.updateRequest, {
      collection: 'Demo Collection',
      request: 'Get User',
      name: 'Get User v2',
      dryRun: true,
    });

    const preview = await handler.handle(ctx) as Record<string, unknown>;
    expect(preview).toMatchObject({ preview: true, dryRun: true });
    expect(preview.requiresConfirmation).toBeUndefined();
    expect(preview.previewHash).toMatch(/^[a-f0-9]{64}$/);
    expect(ctx.services.collection.updateRequest).not.toHaveBeenCalled();
    expect(events).toHaveLength(0);

    ctx.args = { collection: 'Demo Collection', request: 'Get User', name: 'Get User v2', previewHash: preview.previewHash };
    const applied = await handler.handle(ctx) as Record<string, unknown>;
    expect(applied.updated).toBe(true);
    expect(ctx.services.collection.updateRequest).toHaveBeenCalledTimes(1);
    expect(events).toEqual([expect.objectContaining({
      type: 'apply',
      tool: 'update_request',
      previewHash: preview.previewHash,
      boundToPreview: true,
    })]);
  });

  it('rejects a stale previewHash without writing and records the rejected attempt', async () => {
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.updateRequest)!;
    const { ctx, events } = makeContext(GENERIC_TOOL_NAMES.updateRequest, {
      collection: 'Demo Collection',
      request: 'Get User',
      name: 'Get User v2',
      dryRun: true,
    });
    const preview = await handler.handle(ctx) as { previewHash: string };

    ctx.args = {
      collection: 'Demo Collection',
      request: 'Get User',
      name: 'Changed proposal',
      previewHash: preview.previewHash,
    };
    await expect(handler.handle(ctx)).rejects.toMatchObject({ code: 'NEEDS_APPROVAL' });
    expect(ctx.services.collection.updateRequest).not.toHaveBeenCalled();
    expect(events).toEqual([expect.objectContaining({
      type: 'apply_rejected',
      tool: 'update_request',
      reason: 'stale-preview',
      previewHash: preview.previewHash,
    })]);
  });

  it('keeps delete confirmation required and previews it without deleting', async () => {
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.deleteRequest)!;
    const { ctx, events } = makeContext(GENERIC_TOOL_NAMES.deleteRequest, {
      collection: 'Demo Collection',
      request: 'Get User',
      dryRun: true,
    });

    const preview = await handler.handle(ctx) as Record<string, unknown>;
    expect(preview).toMatchObject({ preview: true, dryRun: true, requiresConfirmation: true });
    expect(ctx.services.collection.deleteRequest).not.toHaveBeenCalled();
    expect(events).toHaveLength(0);

    ctx.args = { collection: 'Demo Collection', request: 'Get User' };
    await expect(handler.handle(ctx)).rejects.toThrow(/confirm/);
    expect(ctx.services.collection.deleteRequest).not.toHaveBeenCalled();
  });

  it('writes metadata-only mutation audit events to a JSONL file', async () => {
    const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'http-forge-mutation-audit-'));
    try {
      const log = new FileMcpMutationAuditLog(workspace);
      await log.append({
        type: 'apply',
        tool: 'update_request',
        collectionId: 'c1',
        requestId: 'r1',
        target: 'Get User',
        previewHash: 'a'.repeat(64),
        boundToPreview: true,
        body: 'must not be persisted',
      } as AuditEvent & { body: string });
      const file = path.join(workspace, '.http-forge', 'audit', 'mutations.jsonl');
      const rows = (await fs.readFile(file, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        type: 'apply',
        tool: 'update_request',
        collectionId: 'c1',
        requestId: 'r1',
        target: 'Get User',
        previewHash: 'a'.repeat(64),
        boundToPreview: true,
      });
      expect(rows[0]).not.toHaveProperty('body');
      expect(rows[0].recordedAt).toEqual(expect.any(Number));
    } finally {
      await fs.rm(workspace, { recursive: true, force: true });
    }
  });
});
