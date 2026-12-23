import { describe, expect, it } from 'vitest';
import { buildMcpToolList } from '../runtime/mcp-tool-builder';
import { getMcpOutputSchema, validateMcpOutput } from '../runtime/mcp-output-schemas';

const envelope = {
  status: 'success',
  summary: 'ok',
  data: { runId: 'r1' },
  artifacts: [],
  warnings: [],
  truncated: false,
  nextActions: [],
};

describe('B-02 precise MCP output schemas', () => {
  it('advertises precise schemas for diagnosis/run/compare tools', () => {
    const tools = buildMcpToolList([], [], { toolMode: 'drilldown' } as never);
    for (const name of ['diagnose_run', 'compare_runs', 'run_request', 'run_suite', 'run_collection']) {
      const schema = tools.find((tool) => tool.name === name)?.outputSchema as Record<string, unknown>;
      expect(schema).toMatchObject({ type: 'object' });
      expect(schema).toHaveProperty('properties');
    }
    expect((tools.find((tool) => tool.name === 'diagnose_run')?.outputSchema as any).required)
      .toContain('nextActions');
  });

  it('validates representative payloads and rejects drift', () => {
    for (const name of ['diagnose_run', 'compare_runs', 'run_request']) {
      const schema = getMcpOutputSchema(name)!;
      expect(validateMcpOutput(schema, envelope)).toEqual([]);
      expect(validateMcpOutput(schema, { ...envelope, status: 'not-a-status' }))
        .toEqual([expect.stringContaining('$.status')]);
      const missing = { ...envelope } as Record<string, unknown>;
      delete missing.nextActions;
      expect(validateMcpOutput(schema, missing)).toContain('$.nextActions: required');
    }
  });

  it('advertises precise schemas for pure JSON read/management tools', () => {
    const tools = buildMcpToolList([], [], { toolMode: 'drilldown' } as never);
    for (const name of ['list_collections', 'list_folders', 'list_requests', 'get_environment', 'list_suites', 'get_suite']) {
      const schema = tools.find((tool) => tool.name === name)?.outputSchema;
      expect(schema).toMatchObject({ type: 'object' });
    }
    expect(validateMcpOutput(getMcpOutputSchema('list_collections')!, {
      ...envelope,
      data: { collections: [{ name: 'Demo' }] },
    })).toEqual([]);
    expect(validateMcpOutput(getMcpOutputSchema('list_collections')!, {
      ...envelope,
      data: {},
    })).toContain('$.data.collections: required');
    expect(validateMcpOutput(getMcpOutputSchema('list_requests')!, {
      collection: 'Demo',
      total: 0,
      offset: 0,
      limit: 50,
      requests: [],
    })).toEqual([]);
  });

  it('validates run suite result shapes and catches missing summary fields', () => {
    const schema = getMcpOutputSchema('run_suite')!;
    expect(validateMcpOutput(schema, {
      suite: 'Smoke',
      environment: 'dev',
      summary: { total: 1, passed: 1, failed: 0, allPassed: true },
    })).toEqual([]);
    expect(validateMcpOutput(schema, {
      suite: 'Smoke',
      environment: 'dev',
      summary: { total: 1 },
    })).toContain('$.summary.passed: required');
  });
});
