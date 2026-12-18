import { describe, expect, it, vi } from 'vitest';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';

const collection = {
  id: 'payments',
  name: 'Payments',
  items: [{ type: 'request', request: { id: 'get-health', name: 'Health' } }],
} as never;

describe('MCP run waitMs', () => {
  it('returns a completed summary when the run finishes within the wait window', async () => {
    const runStore = new McpRunStore();
    const record = runStore.create('Payments', 1);
    const runCollection = vi.fn(async () => {
      setTimeout(() => {
        record.status = 'completed';
        record.summary = { total: 1, passed: 1, failed: 0, allPassed: true };
        record.progress = { completed: 1, total: 1 };
      }, 1);
      return { runId: record.id, status: 'running' };
    });
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.runCollection)!;

    const result = await handler.handle({
      args: { collection: 'Payments', waitMs: 100 },
      collections: [collection],
      runStore,
      callbacks: { runCollection } as never,
    } as never);

    expect(runCollection).toHaveBeenCalledWith(collection, { collection: 'Payments', waitMs: 100, async: true });
    expect(result).toMatchObject({
      runId: record.id,
      status: 'completed',
      summary: { total: 1, passed: 1, failed: 0, allPassed: true },
      timedOut: false,
      waitMs: 100,
    });
  });

  it('returns a pollable run id when the wait window expires', async () => {
    const runStore = new McpRunStore();
    const record = runStore.create('Payments', 1);
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.runCollection)!;

    const result = await handler.handle({
      args: { collection: 'Payments', waitMs: 0 },
      collections: [collection],
      runStore,
      callbacks: { runCollection: async () => ({ runId: record.id, status: 'running' }) } as never,
    } as never);

    expect(result).toMatchObject({
      runId: record.id,
      status: 'running',
      timedOut: true,
      waitMs: 0,
      nextActions: [{ tool: GENERIC_TOOL_NAMES.getRunStatus, args: { runId: record.id } }],
    });
  });

  it('caps failures included in a waited run response and routes to bounded diagnosis', async () => {
    const runStore = new McpRunStore();
    const record = runStore.create('Payments', 51);
    const runCollection = async () => {
      record.status = 'completed';
      record.summary = { total: 51, passed: 0, failed: 51, allPassed: false };
      record.failedRequests = Array.from({ length: 51 }, (_, index) => ({ requestId: `r-${index}` }));
      return { runId: record.id, status: 'running' };
    };
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.runCollection)!;

    const result = await handler.handle({
      args: { collection: 'Payments', waitMs: 100 },
      collections: [collection],
      runStore,
      callbacks: { runCollection } as never,
    } as never) as { failedRequests: unknown[]; truncated: boolean; nextActions: Array<{ tool: string; args: Record<string, unknown> }> };

    expect(result.failedRequests).toHaveLength(50);
    expect(result.truncated).toBe(true);
    expect(result.nextActions).toEqual([{
      tool: GENERIC_TOOL_NAMES.diagnoseRun,
      args: { runId: record.id, offset: 0, limit: 50 },
      why: 'Diagnose the first bounded page of failures; the diagnosis result provides the next page action.',
    }]);
  });

  it('preserves the existing async callback behavior when waitMs is omitted', async () => {
    const runStore = new McpRunStore();
    const runCollection = vi.fn(async (_col, args) => ({ status: args.async === true ? 'running' : 'completed' }));
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.runCollection)!;

    await expect(handler.handle({
      args: { collection: 'Payments', async: true },
      collections: [collection],
      runStore,
      callbacks: { runCollection } as never,
    } as never)).resolves.toMatchObject({ status: 'running' });
    expect(runCollection).toHaveBeenCalledWith(collection, { collection: 'Payments', async: true });
  });

  it('caps waitMs at the server maximum', async () => {
    const runStore = new McpRunStore();
    const record = runStore.create('Payments', 1);
    const runCollection = async () => {
      record.status = 'completed';
      record.summary = { total: 1, passed: 1, failed: 0, allPassed: true };
      return { runId: record.id, status: 'running' };
    };
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.runCollection)!;

    await expect(handler.handle({
      args: { collection: 'Payments', waitMs: 10001 },
      collections: [collection],
      runStore,
      callbacks: { runCollection } as never,
    } as never)).resolves.toMatchObject({ waitMs: 10000, timedOut: false });
  });
});
