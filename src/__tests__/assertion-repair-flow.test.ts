import { describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Collection, CollectionRequestItem } from '../types/collection';
import type { McpDispatchServices, McpToolContext } from '../runtime/mcp-handlers/types';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';

const BASE_SCRIPT = `pm.test('old status', () => pm.response.to.have.status(201));`;
const REPAIRED_SCRIPT = `pm.test('new status', () => pm.response.to.have.status(200));`;

function createWorld(method = 'GET', hostApproval = true) {
  const request: CollectionRequestItem = {
    type: 'request',
    id: 'request-1',
    name: 'Get record',
    method,
    url: 'http://localhost:4312/records/1',
    headers: [],
    query: [],
    body: null,
    scripts: {},
  } as unknown as CollectionRequestItem;
  const collection = {
    id: 'collection-1',
    name: 'Records',
    description: '',
    items: [request],
    version: 1,
  } as unknown as Collection;
  let currentScript = BASE_SCRIPT;
  let writes = 0;
  let executions = 0;
  const auditEvents: Array<{ type: string; verificationStatus?: string }> = [];
  const runStore = new McpRunStore();
  const proposal = runStore.createAssertionRepairProposal({
    collectionId: collection.id,
    requestId: request.id,
    requestName: request.name,
    beforeEvidence: { status: 401, allPassed: false, failedAssertions: ['status is authorized'] },
    baseScript: BASE_SCRIPT,
    proposedScript: REPAIRED_SCRIPT,
  });
  const services = {
    collection: {
      getRequestScript: () => currentScript,
      setRequestScript: async (_collectionId: string, _requestId: string, _phase: string, script: string) => {
        writes += 1;
        currentScript = script;
        return true;
      },
    } as unknown as McpDispatchServices['collection'],
    assertionRepairApproval: async () => hostApproval,
    assertionRepairAuditLog: {
      append: async (event: { type: string; verificationStatus?: string }) => { auditEvents.push(event); },
    },
    testSuite: {} as McpDispatchServices['testSuite'],
    environmentConfig: {} as McpDispatchServices['environmentConfig'],
    resultStorage: {} as McpDispatchServices['resultStorage'],
  };
  const context = (args: Record<string, unknown>): McpToolContext => ({
    tool: GENERIC_TOOL_NAMES.applyAssertionRepair,
    args,
    services,
    runStore,
    collections: [collection],
    callbacks: {
      runRequest: async () => {
        executions += 1;
        return {
          status: 200,
          ok: true,
          allPassed: true,
          assertions: [{ name: 'status is 200', passed: true, status: 'passed' }],
        };
      },
      runFolder: async () => ({}),
      runCollection: async () => ({}),
      runSuite: async () => ({}),
    },
  });
  return {
    collection,
    context,
    proposal,
    runStore,
    get currentScript() { return currentScript; },
    get writes() { return writes; },
    get executions() { return executions; },
    auditEvents,
  };
}

function applyArgs(world: ReturnType<typeof createWorld>, overrides: Record<string, unknown> = {}) {
  return {
    collection: world.collection.name,
    request: 'Get record',
    proposalId: world.proposal.id,
    proposalHash: world.proposal.proposalHash,
    approved: true,
    ...overrides,
  };
}

describe('approved assertion repair flow', () => {
  const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.applyAssertionRepair)!;

  it('does not write or run when explicit approval is absent', async () => {
    const world = createWorld();

    await expect(handler.handle(world.context(applyArgs(world, { approved: false })))).rejects.toThrow('explicit user approval');
    expect(world.writes).toBe(0);
    expect(world.executions).toBe(0);
    expect(world.currentScript).toBe(BASE_SCRIPT);
  });

  it('requires approval from the trusted host prompt even when the caller sets approved=true', async () => {
    const world = createWorld('GET', false);

    await expect(handler.handle(world.context(applyArgs(world)))).rejects.toThrow('not approved in the host prompt');
    expect(world.writes).toBe(0);
    expect(world.executions).toBe(0);
    expect(world.currentScript).toBe(BASE_SCRIPT);
    expect(world.auditEvents.map((event) => event.type)).toEqual(['apply_rejected']);
  });

  it('blocks application when the MCP host has no trusted approval provider', async () => {
    const world = createWorld();
    const context = world.context(applyArgs(world));
    delete context.services.assertionRepairApproval;

    await expect(handler.handle(context)).rejects.toThrow('no trusted approval prompt');
    expect(world.writes).toBe(0);
    expect(world.executions).toBe(0);
  });

  it('rejects a changed preview hash and a stale base script', async () => {
    const changedHash = createWorld();
    await expect(handler.handle(worldContext(changedHash, { proposalHash: 'changed' }))).rejects.toThrow('does not match the preview');
    expect(changedHash.writes).toBe(0);

    const stale = createWorld();
    const service = stale.context(applyArgs(stale)).services.collection as unknown as {
      getRequestScript: () => string;
    };
    const old = service.getRequestScript;
    service.getRequestScript = () => `${old()}\n// edited after preview`;
    await expect(handler.handle(stale.context(applyArgs(stale)))).rejects.toThrow('changed after preview');
    expect(stale.writes).toBe(0);
  });

  it('applies once and verifies a safe method only in the explicit environment', async () => {
    const world = createWorld();
    const result = await handler.handle(world.context(applyArgs(world, { environment: 'Local QA' }))) as {
      status: string;
      data: { verification: {
        status: string;
        environment: string;
        responseStatus: number;
        before: { status: number; failedAssertions: string[] };
        after: { status: number; assertions: Array<{ name: string; passed: boolean }> };
        recordedAt: number;
      } };
    };

    expect(world.currentScript).toBe(REPAIRED_SCRIPT);
    expect(world.writes).toBe(1);
    expect(world.executions).toBe(1);
    expect(result).toMatchObject({
      status: 'success',
      data: { verification: {
        status: 'verified',
        environment: 'Local QA',
        responseStatus: 200,
        before: { status: 401, failedAssertions: ['status is authorized'] },
        after: { status: 200, assertions: [{ name: 'status is 200', passed: true }] },
      } },
    });
    expect(result.data.verification.recordedAt).toBeGreaterThan(0);
    expect(world.auditEvents).toEqual([
      expect.objectContaining({ type: 'apply_authorized' }),
      expect.objectContaining({ type: 'apply_completed', verificationStatus: 'verified' }),
    ]);
    await expect(handler.handle(world.context(applyArgs(world, { environment: 'Local QA' })))).rejects.toThrow('already been applied');
  });

  it('applies after approval but skips automatic verification for unsafe methods', async () => {
    const world = createWorld('POST');
    const result = await handler.handle(world.context(applyArgs(world, { environment: 'Local QA' }))) as {
      data: { verification: { status: string; reason: string } };
    };

    expect(world.writes).toBe(1);
    expect(world.executions).toBe(0);
    expect(result.data.verification.status).toBe('inconclusive');
    expect(result.data.verification.reason).toContain('method is not safe');
  });

  it('does not run verification without an explicit environment even for a safe method', async () => {
    const world = createWorld('GET');
    const result = await handler.handle(world.context(applyArgs(world))) as {
      data: { verification: { status: string; reason: string } };
    };

    expect(world.writes).toBe(1);
    expect(world.executions).toBe(0);
    expect(result.data.verification.status).toBe('inconclusive');
    expect(result.data.verification.reason).toContain('explicit environment');
  });

  it('verifies an approved repair against a controlled local fixture server', async () => {
    const seen: string[] = [];
    const server = createServer((request, response) => {
      seen.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end('{"id":7,"name":"Ada"}');
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const address = server.address() as AddressInfo;
    try {
      const world = createWorld('GET');
      (world.collection.items[0] as { url?: string }).url = `http://127.0.0.1:${address.port}/records/1`;
      const context = world.context(applyArgs(world, { environment: 'Local QA' }));
      context.callbacks.runRequest = async (collection) => {
        const request = collection.items[0] as { url?: string };
        const response = await fetch(String(request.url));
        const passed = response.status === 200;
        return {
          status: response.status,
          allPassed: passed,
          assertions: [{ name: 'status is 200', passed, status: passed ? 'passed' : 'failed' }],
        };
      };

      const result = await handler.handle(context) as {
        data: { verification: {
          status: string;
          environment: string;
          responseStatus?: number;
          allPassed?: boolean;
          after?: { assertions: Array<{ name: string; passed: boolean }> };
        } };
      };

      expect(seen).toEqual(['GET /records/1']);
      expect(result.data.verification).toMatchObject({
        status: 'verified',
        environment: 'Local QA',
        responseStatus: 200,
        allPassed: true,
        after: { assertions: [{ name: 'status is 200', passed: true }] },
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  function worldContext(world: ReturnType<typeof createWorld>, overrides: Record<string, unknown> = {}) {
    return world.context(applyArgs(world, overrides));
  }
});
