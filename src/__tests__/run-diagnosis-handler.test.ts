import { describe, expect, it } from 'vitest';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';

describe('diagnose_run MCP handler', () => {
  it('classifies stored failures without returning request or response bodies', () => {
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
    const result = handler.handle({ args: { runId: run.id }, runStore: store } as never) as {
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

  it('reports an in-progress run without attempting diagnosis', () => {
    const store = new McpRunStore();
    const run = store.create('payments', 3);
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.diagnoseRun)!;

    expect(handler.handle({ args: { runId: run.id }, runStore: store } as never)).toMatchObject({
      status: 'running',
      data: {
        runId: run.id,
        runStatus: 'running',
        progress: { completed: 0, total: 3 },
      },
      nextActions: [{ tool: GENERIC_TOOL_NAMES.getRunStatus }],
    });
  });

  it('bounds diagnosis and returns a follow-up action for the remaining failures', () => {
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

    expect(handler.handle({ args: { runId: run.id }, runStore: store } as never)).toMatchObject({
      status: 'success',
      truncated: true,
      data: {
        diagnosed: 50,
        clusterCount: 1,
        clusters: [{ category: 'server', reasonCode: 'HTTP_SERVER_FAILURE', failureCount: 50 }],
        evidencePage: { shown: 50, total: 51, truncated: true },
      },
      nextActions: [{
        tool: GENERIC_TOOL_NAMES.getFailedRequests,
        args: { runId: run.id, offset: 50, limit: 50 },
      }],
    });
  });

  it('groups matching failure causes and links each affected iteration to evidence', () => {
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
    const result = handler.handle({ args: { runId: run.id }, runStore: store } as never) as {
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
