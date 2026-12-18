import { describe, expect, it } from 'vitest';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';

describe('MCP run follow-up actions', () => {
  it('returns a structured diagnosis action with failed run summaries', async () => {
    const store = new McpRunStore();
    const record = store.create('Payments', 1);
    record.status = 'completed';
    record.summary = { total: 1, passed: 0, failed: 1, allPassed: false };
    record.failedRequests = [{ requestId: 'login', name: 'Login', iteration: 1, status: 500 }];
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.getRunSummary)!;

    const result = await handler.handle({ args: { runId: record.id }, runStore: store } as never) as { nextActions: unknown[]; _nextStep: string };
    expect(result).toMatchObject({
      nextActions: [{
        tool: GENERIC_TOOL_NAMES.diagnoseRun,
        args: { runId: record.id, offset: 0, limit: 50 },
      }],
    });
    expect(result._nextStep).not.toContain('MUST');
  });

  it('provides a status poll action while a run remains in progress', async () => {
    const store = new McpRunStore();
    const record = store.create('Payments', 2);
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.getRunSummary)!;

    expect(handler.handle({ args: { runId: record.id }, runStore: store } as never)).toMatchObject({
      status: 'running',
      nextActions: [{ tool: GENERIC_TOOL_NAMES.getRunStatus, args: { runId: record.id } }],
    });
  });
});
