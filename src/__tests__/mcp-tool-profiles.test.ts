import { describe, expect, it } from 'vitest';
import { buildMcpToolList } from '../runtime/mcp-tool-builder';

const config = (toolProfile: string) => ({
  toolMode: 'drilldown',
  toolProfile,
  excludedCollections: [],
  excludedSuites: [],
} as never);

describe('B-07 MCP tool profiles', () => {
  it('keeps the default/full list unchanged', () => {
    const full = buildMcpToolList([], [], config('full'));
    const omitted = buildMcpToolList([], [], { toolMode: 'drilldown' } as never);
    expect(omitted.map((t) => t.name)).toEqual(full.map((t) => t.name));
  });

  it('never exposes write tools in read-only mode', () => {
    const tools = buildMcpToolList([], [], config('read-only'));
    expect(tools.length).toBeGreaterThan(0);
    expect(tools.every((tool) => tool.annotations?.readOnlyHint === true)).toBe(true);
    for (const name of ['update_request', 'delete_suite', 'apply_env_vars', 'run_request', 'create_collection']) {
      expect(tools.some((tool) => tool.name === name)).toBe(false);
    }
  });

  it('produces deterministic profile membership for diagnose, maintain and author', () => {
    const diagnose = buildMcpToolList([], [], config('diagnose')).map((t) => t.name);
    expect(diagnose).toEqual(expect.arrayContaining(['diagnose_run', 'run_request', 'get_run_status', 'compare_runs']));
    expect(diagnose).not.toContain('update_request');
    expect(new Set(diagnose).size).toBe(diagnose.length);

    const maintain = buildMcpToolList([], [], config('maintain')).map((t) => t.name);
    expect(maintain).toEqual(expect.arrayContaining(['update_request', 'check_drift', 'qa_api', 'diagnose_run']));

    const author = buildMcpToolList([], [], config('author')).map((t) => t.name);
    expect(author).toEqual(expect.arrayContaining(['update_request', 'create_request', 'design_api_from_intent']));
    expect(author).not.toContain('run_suite');
    expect(new Set(author).size).toBe(author.length);
  });
});
