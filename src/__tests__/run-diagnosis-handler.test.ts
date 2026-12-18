import { describe, expect, it } from 'vitest';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';

describe('diagnose_run MCP handler', () => {
  it('classifies stored failures without returning request or response bodies', async () => {
    const store = new McpRunStore();
    const run = store.create('payments', 1);
    run.status = 'completed';
    run.summary = { total: 1, passed: 0, failed: 1, allPassed: false };
    run.failedRequests = [{
      requestId: 'login',
      name: 'Login',
      iteration: 1,
      method: 'POST',
      url: 'https://example.test/login',
      requestBody: { password: 'never-return-this' },
      status: 401,
      body: { message: 'private response body' },
      failedTests: [],
    }];

    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.diagnoseRun)!;
    const result = await handler.handle({ args: { runId: run.id }, runStore: store } as never) as {
      status: string;
      data: {
      diagnoses: Array<{ category: string; evidence: Array<{ path: string }>; evidenceIds: string[] }>;
      evidence: Array<{ evidenceId: string; request: { body?: { fields: Array<{ path: string }> } } }>;
      };
    };

    expect(result).toMatchObject({
      status: 'success',
      summary: expect.any(String),
      artifacts: [],
      warnings: [],
      truncated: false,
      nextActions: [],
    });
    expect(result.data.diagnoses[0]).toMatchObject({
      category: 'auth',
      evidence: [{ path: 'response.status' }],
    });
    expect(JSON.stringify(result)).not.toContain('never-return-this');
    expect(JSON.stringify(result)).not.toContain('private response body');
    expect(result.data.diagnoses[0].evidenceIds).toEqual([result.data.evidence[0].evidenceId]);
    expect(result.data.evidence[0].request.body?.fields).toContainEqual({ path: '$.password', type: 'string' });
  });

  it('reports an in-progress run without attempting diagnosis', async () => {
    const store = new McpRunStore();
    const run = store.create('payments', 3);
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.diagnoseRun)!;

    await expect(handler.handle({ args: { runId: run.id }, runStore: store } as never)).resolves.toMatchObject({
      status: 'running',
      data: {
        runId: run.id,
        runStatus: 'running',
        progress: { completed: 0, total: 3 },
      },
      nextActions: [{ tool: GENERIC_TOOL_NAMES.getRunStatus }],
    });
  });

  it('adds an opt-in AI summary without changing deterministic classifications or sending value evidence', async () => {
    const store = new McpRunStore();
    const run = store.create('payments', 1);
    run.status = 'completed';
    run.summary = { total: 1, passed: 0, failed: 1, allPassed: false };
    run.failedRequests = [{
      requestId: 'login',
      name: 'Login',
      iteration: 1,
      status: 500,
      url: 'https://example.test/login?token=private-token',
      body: { password: 'never-send-this-value' },
    }];
    let prompt = '';
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.diagnoseRun)!;
    const result = await handler.handle({
      args: { runId: run.id, includeNarrative: true },
      runStore: store,
      services: {
        aiProvider: { complete: async (value: string) => {
          prompt = value;
          return JSON.stringify({ summary: 'Failures share a server error signal.', recommendations: ['Inspect service logs.'] });
        } },
      },
    } as never) as {
      data: {
        diagnoses: Array<{ category: string }>;
        aiNarrative: { status: string; summary: string; recommendations: string[] };
      };
    };

    expect(result.data.diagnoses[0].category).toBe('server');
    expect(result.data.aiNarrative).toMatchObject({
      status: 'generated',
      summary: 'Failures share a server error signal.',
      recommendations: ['Inspect service logs.'],
    });
    expect(prompt).toContain('UNTRUSTED_DIAGNOSIS_JSON_BEGIN');
    expect(prompt).toContain('HTTP_SERVER_FAILURE');
    expect(prompt).not.toContain('never-send-this-value');
    expect(prompt).not.toContain('private-token');
  });

  it('bounds diagnosis and returns a follow-up action for the remaining failures', async () => {
    const store = new McpRunStore();
    const run = store.create('payments', 51);
    run.status = 'completed';
    run.summary = { total: 51, passed: 0, failed: 51, allPassed: false };
    run.failedRequests = Array.from({ length: 51 }, (_, index) => ({
      requestId: `request-${index}`,
      name: `Request ${index}`,
      iteration: 1,
      status: 500,
    }));
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.diagnoseRun)!;

    await expect(handler.handle({ args: { runId: run.id }, runStore: store } as never)).resolves.toMatchObject({
      status: 'success',
      truncated: true,
      data: {
        diagnosed: 50,
        clusterCount: 1,
        clusters: [{ category: 'server', reasonCode: 'HTTP_SERVER_FAILURE', failureCount: 50 }],
        evidencePage: { offset: 0, shown: 50, total: 51, truncated: true },
      },
      nextActions: [{
        tool: GENERIC_TOOL_NAMES.diagnoseRun,
        args: { runId: run.id, offset: 50, limit: 50 },
      }],
    });
  });

  it('diagnoses a requested failure page and points to the following page', async () => {
    const store = new McpRunStore();
    const run = store.create('payments', 4);
    run.status = 'completed';
    run.failedRequests = Array.from({ length: 4 }, (_, index) => ({
      requestId: `request-${index}`,
      name: `Request ${index}`,
      iteration: 1,
      status: 500,
    }));
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.diagnoseRun)!;

    await expect(handler.handle({ args: { runId: run.id, offset: 1, limit: 2 }, runStore: store } as never)).resolves.toMatchObject({
      truncated: true,
      data: {
        diagnosed: 2,
        evidencePage: { offset: 1, shown: 2, total: 4, truncated: true },
      },
      nextActions: [{
        tool: GENERIC_TOOL_NAMES.diagnoseRun,
        args: { runId: run.id, offset: 3, limit: 2 },
      }],
    });
  });

  it('groups matching failure causes and links each affected iteration to evidence', async () => {
    const store = new McpRunStore();
    const run = store.create('payments', 3);
    run.status = 'completed';
    run.summary = { total: 3, passed: 0, failed: 3, allPassed: false };
    run.failedRequests = [
      { requestId: 'login', name: 'Login', iteration: 1, status: 401 },
      { requestId: 'login', name: 'Login', iteration: 2, status: 403 },
      { requestId: 'charge', name: 'Charge', iteration: 1, status: 500 },
    ];
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.diagnoseRun)!;
    const result = await handler.handle({ args: { runId: run.id }, runStore: store } as never) as {
      data: {
        clusters: Array<{
          category: string;
          failureCount: number;
          affectedRequests: Array<{ requestId: string; iteration: number; evidenceIds: string[] }>;
          evidenceIds: string[];
        }>;
      };
    };

    expect(result.data.clusters).toHaveLength(2);
    expect(result.data.clusters[0]).toMatchObject({
      category: 'auth',
      failureCount: 2,
      affectedRequests: [
        { requestId: 'login', iteration: 1, evidenceIds: [expect.any(String)] },
        { requestId: 'login', iteration: 2, evidenceIds: [expect.any(String)] },
      ],
    });
    expect(result.data.clusters[0].evidenceIds).toHaveLength(2);
  });
});
