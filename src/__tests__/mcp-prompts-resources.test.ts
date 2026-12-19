import { describe, expect, it } from 'vitest';
import { MCP_PROMPTS, buildPromptResult } from '../runtime/mcp-prompts';
import { listMcpResources, readMcpResource } from '../runtime/mcp-resources';
import { McpRunStore } from '../runtime/mcp-run-store';
import type { Collection } from '../types/collection';

function makeCollection(): Collection {
  return {
    id: 'c1',
    name: 'Demo Collection',
    description: '',
    version: 1,
    items: [{
      type: 'request', id: 'r1', name: 'Get User', method: 'GET',
      url: 'https://example.test/users?token=url-secret', headers: [], query: [], body: null, scripts: {},
    }],
  } as unknown as Collection;
}

describe('B-08 MCP prompts and resources', () => {
  it('lists the added guided prompts', () => {
    const names = MCP_PROMPTS.map((p) => p.name);
    expect(names).toEqual(expect.arrayContaining([
      'analyze-test-failure', 'suggest-assertions', 'review-collection',
      'diagnose-and-repair', 'drift-maintenance', 'assertion-quality', 'run-review',
    ]));
  });

  it('builds guided prompts with untrusted evidence boundaries', async () => {
    const collection = makeCollection();
    const service = { getAllCollections: () => [collection] } as never;
    const runStore = new McpRunStore();
    const run = runStore.create('Smoke', 1);
    run.status = 'completed';
    run.summary = { total: 1, passed: 1, failed: 0, allPassed: true };

    const repair = await buildPromptResult('diagnose-and-repair', { runId: run.id }, service, runStore);
    expect(repair.messages[0].content.text).toContain('apply_assertion_repair');
    expect(repair.messages[0].content.text).toContain('Never auto-apply');

    const drift = await buildPromptResult('drift-maintenance', { projectPath: 'token: project-secret' }, service, runStore);
    expect(drift.messages[0].content.text).toContain('check_drift');
    expect(drift.messages[0].content.text).toContain('propose_update');
    expect(drift.messages[0].content.text).toContain('UNTRUSTED_PROJECT_PATH_BEGIN');
    expect(drift.messages[0].content.text).not.toContain('project-secret');

    const review = await buildPromptResult('run-review', { runId: run.id }, service, runStore);
    expect(review.messages[0].content.text).toContain('Review task');
  });

  it('lists and reads bounded resources', async () => {
    const collection = makeCollection();
    const runStore = new McpRunStore();
    const run = runStore.create('Smoke', 1);
    const ctx = {
      collectionService: { getAllCollections: () => [collection] } as never,
      testSuiteService: { getAllSuites: async () => [{ id: 's1', name: 'Smoke', nodes: [] }] } as never,
      runStore,
    };
    const resources = await listMcpResources(ctx);
    expect(resources.map((r) => r.uri)).toEqual(expect.arrayContaining([
      'http-forge://collections/c1',
      'http-forge://suites/s1',
      'http-forge://runs/latest',
    ]));
    const col = await readMcpResource('http-forge://collections/c1', ctx);
    expect(col.text).toContain('Get User');
    expect(col.text).not.toContain('url-secret');
    const latest = await readMcpResource('http-forge://runs/latest', ctx);
    expect(latest.text).toContain(run.id);
    await expect(readMcpResource('http-forge://missing', ctx)).rejects.toThrow(/Resource not found/);
  });
});
