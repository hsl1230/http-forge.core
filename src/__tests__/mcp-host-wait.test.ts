import { describe, expect, it } from 'vitest';
import { dispatchGenericTool } from '../runtime/mcp-dispatcher';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';
import type { McpDispatchServices } from '../runtime/mcp-handlers/types';

describe('B-04 host-level waitMs cap and cancellation integration', () => {
  it('caps waitMs, returns a pollable runId on timeout, and supports host cancellation', async () => {
    const collection = { id: 'c1', name: 'Demo', items: [{ type: 'request', id: 'r1', name: 'Get' }] } as never;
    const services = {
      collection: { getAllCollections: () => [collection] } as unknown as McpDispatchServices['collection'],
      testSuite: {} as McpDispatchServices['testSuite'],
      environmentConfig: {} as McpDispatchServices['environmentConfig'],
      resultStorage: {} as McpDispatchServices['resultStorage'],
    } as McpDispatchServices;
    const runStore = new McpRunStore();
    let receivedWaitMs = -1;
    const runId = (() => {
      const record = runStore.create('Demo', 1);
      return record.id;
    })();
    const callbacks = {
      runRequest: async () => ({}),
      runFolder: async () => ({}),
      runCollection: async (_col: unknown, args: Record<string, unknown>) => {
        receivedWaitMs = typeof args.waitMs === 'number' ? args.waitMs : -1;
        return { runId, status: 'running' };
      },
      runSuite: async () => ({}),
    };

    const result = await dispatchGenericTool(
      GENERIC_TOOL_NAMES.runCollection,
      { collection: 'Demo', waitMs: 20 },
      services,
      runStore,
      callbacks,
    ) as Record<string, unknown>;
    // The host callback receives the bounded wait value and the handler times out.
    expect(receivedWaitMs).toBe(20);
    expect(result).toMatchObject({ runId, status: 'running', timedOut: true, waitMs: 20 });

    const cancel = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.cancelRun)!;
    const cancelled = await cancel.handle({
      args: { runId }, runStore,
    } as never) as Record<string, unknown>;
    expect(cancelled).toMatchObject({ runId, status: 'cancelled', cancelled: true });

    const status = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.getRunStatus)!;
    const after = await status.handle({ args: { runId }, runStore, services } as never) as Record<string, unknown>;
    expect(after).toMatchObject({ runId, status: 'cancelled' });
  });
});
