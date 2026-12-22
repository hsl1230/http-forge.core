import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:net';
import { createMcpRuntime, type McpRuntimeHandle } from '../index';

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      probe.close(() => resolve(port));
    });
  });
}

function postJson(port: number, payload: Record<string, unknown>): Promise<any> {
  return new Promise((resolve, reject) => {
    fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    }).then(async (response) => {
      resolve(await response.json());
    }).catch(reject);
  });
}

describe('core MCP read-only profile enforcement', () => {
  let runtime: McpRuntimeHandle;
  let workspace: string;
  let port: number;

  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), 'http-forge-mcp-readonly-'));
    writeFileSync(
      join(workspace, 'http-forge.config.json'),
      JSON.stringify({ mcp: { toolMode: 'drilldown', toolProfile: 'read-only' } }),
    );
    port = await freePort();
    runtime = await createMcpRuntime({ workspaceFolder: workspace, port, host: '127.0.0.1' });
    await runtime.start();
  }, 30_000);

  afterAll(async () => {
    await runtime?.stop();
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  });

  it('does not advertise write tools', async () => {
    const response = await postJson(port, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    const names = response.result.tools.map((tool: { name: string }) => tool.name);
    expect(names).not.toContain('create_collection');
    expect(names).toContain('list_collections');
  });

  it('rejects direct calls to tools hidden by the read-only profile', async () => {
    const response = await postJson(port, {
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'create_collection', arguments: { name: 'should-not-be-created' } },
    });

    expect(response.error).toMatchObject({
      code: -32603,
      data: { code: 'FORBIDDEN' },
    });
  });

  it('still allows advertised read-only tools', async () => {
    const response = await postJson(port, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'list_collections', arguments: {} },
    });

    expect(response.result).toBeDefined();
    expect(response.error).toBeUndefined();
  });
});