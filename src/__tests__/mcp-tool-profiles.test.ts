import { describe, expect, it } from 'vitest';
import { buildMcpToolList } from '../runtime/mcp-tool-builder';
import { applyToolProfile, assertToolAllowed, DEFAULT_MCP_TOOL_PROFILE, isGenericToolInProfile } from '../runtime/mcp-tool-profiles';
import { DEFAULT_CONFIG } from '../infrastructure/config';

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

    expect(diagnose).not.toContain('apply_assertion_repair');

    const maintain = buildMcpToolList([], [], config('maintain')).map((t) => t.name);
    expect(maintain).toEqual(expect.arrayContaining(['check_drift', 'propose_update', 'review_suite', 'diagnose_run', 'run_request']));
    expect(new Set(maintain).size).toBe(maintain.length);

    const author = buildMcpToolList([], [], config('author')).map((t) => t.name);
    expect(author).toEqual(expect.arrayContaining(['update_request', 'create_request', 'design_api_from_intent', 'apply_assertion_repair']));
    expect(author).not.toContain('run_suite');
    expect(new Set(author).size).toBe(author.length);
  });

  it('keeps maintain report-only: no definition writes or applies', () => {
    const maintain = buildMcpToolList([], [], config('maintain')).map((t) => t.name);
    const writers = maintain.filter((name) =>
      /^(create|update|delete|rename|duplicate|set|unset|remove|move|reorder|add|apply)_/.test(name)
      || ['qa_api', 'generate_test_suite', 'generate_workflow', 'design_api_from_intent', 'scaffold_collection_from_openapi'].includes(name));
    expect(writers).toEqual([]);
  });

  it('exposes flat-mode run tools only to profiles that can execute', () => {
    const tools = [
      { name: 'request__c1__r1' }, { name: 'collection__c1' }, { name: 'folder__c1__f' }, { name: 'suite__s1' },
      { name: 'acme_request__c1__r1' }, { name: 'update_request' },
    ];
    const names = (profile: string) => applyToolProfile(tools, profile as never).map((t) => t.name);
    expect(names('execution')).toEqual(['request__c1__r1', 'collection__c1', 'folder__c1__f', 'suite__s1', 'acme_request__c1__r1']);
    expect(names('diagnose')).toEqual(names('execution'));
    expect(names('author')).toEqual(['update_request']);
    expect(names('read-only')).toEqual([]);
  });

  it('rejects calls outside the active profile with an actionable FORBIDDEN error', () => {
    expect(() => assertToolAllowed('delete_suite', new Set(['run_suite']), 'execution')).toThrow(/toolProfile "execution".*mcp\.toolProfile/);
    expect(() => assertToolAllowed('run_suite', new Set(['run_suite']), 'execution')).not.toThrow();
    expect(() => assertToolAllowed('delete_suite', new Set(), 'full')).not.toThrow();
  });

  it('judges generic tools by the profile even when the tool list leaves them out (flat mode)', () => {
    // Flat mode lists only per-request tools; generic tools stay callable within the profile.
    const flatList = new Set(['request__c1__r1']);
    expect(() => assertToolAllowed('list_collections', flatList, 'execution')).not.toThrow();
    expect(() => assertToolAllowed('get_run_summary', flatList, 'execution')).not.toThrow();
    expect(() => assertToolAllowed('list_collections', flatList, 'read-only')).not.toThrow();
    expect(() => assertToolAllowed('update_request', flatList, 'execution')).toThrow(/FORBIDDEN|toolProfile/);
    expect(() => assertToolAllowed('update_request', flatList, 'read-only')).toThrow(/toolProfile/);
    expect(() => assertToolAllowed('update_request', flatList, 'author')).not.toThrow();
    // Flat tools are still judged by the list, so an excluded collection stays unreachable.
    expect(() => assertToolAllowed('request__hidden__r1', flatList, 'execution')).toThrow(/toolProfile/);
    expect(isGenericToolInProfile('not_a_tool', 'execution')).toBe(false);
  });

  it('defaults to the execution profile when the config does not choose one', () => {
    expect(DEFAULT_MCP_TOOL_PROFILE).toBe('execution');
    expect(DEFAULT_CONFIG.mcp?.toolProfile).toBe('execution');
    expect(DEFAULT_CONFIG.mcp?.mutationPreview).toBe('required');
  });
});
