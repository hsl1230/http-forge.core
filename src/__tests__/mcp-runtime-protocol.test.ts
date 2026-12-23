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

function postJson(port: number, payload: Record<string, unknown>, protocolVersion?: string): Promise<any> {
  return new Promise((resolve, reject) => {
    fetch(`http://127.0.0.1:${port}/mcp`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(protocolVersion ? { 'Mcp-Protocol-Version': protocolVersion } : {}),
      },
      body: JSON.stringify(payload),
    }).then(async (response) => {
      resolve(await response.json());
    }).catch(reject);
  });
}

describe('core MCP HTTP adapter contract', () => {
  let runtime: McpRuntimeHandle;
  let workspace: string;
  let port: number;

  beforeAll(async () => {
    workspace = mkdtempSync(join(tmpdir(), 'http-forge-mcp-runtime-'));
    // An empty workspace defaults to flat mode (no generic tools); force the
    // generic drill-down surface so protocol behavior can be tested directly.
    writeFileSync(
      join(workspace, 'http-forge.config.json'),
      JSON.stringify({ mcp: { toolMode: 'drilldown' } }),
    );
    port = await freePort();
    runtime = await createMcpRuntime({ workspaceFolder: workspace, port, host: '127.0.0.1' });
    await runtime.start();
  }, 30_000);

  afterAll(async () => {
    await runtime?.stop();
    if (workspace) rmSync(workspace, { recursive: true, force: true });
  });

  it('negotiates the protocol and advertises guidance without imperative requirements', async () => {
    const response = await postJson(port, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-11-25' },
    });

    expect(response.result).toMatchObject({
      protocolVersion: '2025-11-25',
      serverInfo: { name: 'http-forge' },
    });
    expect(response.result.instructions).toContain('nextActions');
    expect(response.result.instructions).not.toContain('MUST');
  });

  it('filters protocol-only tool fields and keeps the text fallback contract', async () => {
    const legacy = await postJson(port, { jsonrpc: '2.0', id: 2, method: 'tools/list' }, '2024-11-05');
    const legacyDiagnose = legacy.result.tools.find((tool: { name: string }) => tool.name === 'diagnose_run');
    expect(legacyDiagnose).toBeDefined();
    expect(legacyDiagnose).not.toHaveProperty('outputSchema');

    const modern = await postJson(port, { jsonrpc: '2.0', id: 3, method: 'tools/list' }, '2025-06-18');
    const modernDiagnose = modern.result.tools.find((tool: { name: string }) => tool.name === 'diagnose_run');
    expect(modernDiagnose).toMatchObject({ outputSchema: { type: 'object' } });
  });

  it('returns deduplicated structuredContent for management tools and keeps legacy text fields', async () => {
    const modern = await postJson(port, {
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/list',
    }, '2025-06-18');
    const listCollections = modern.result.tools.find((tool: { name: string }) => tool.name === 'list_collections');
    expect(listCollections).toMatchObject({ outputSchema: { type: 'object' } });
    expect(listCollections.outputSchema.required).toEqual(
      expect.arrayContaining(['status', 'summary', 'data', 'nextActions']),
    );

    const modernCall = await postJson(port, {
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'list_collections', arguments: {} },
    }, '2025-06-18');
    expect(modernCall.result.structuredContent).toMatchObject({
      status: 'success',
      data: { collections: [] },
    });
    expect(modernCall.result.structuredContent).not.toHaveProperty('collections');
    const modernText = JSON.parse(modernCall.result.content[0].text);
    expect(modernText).toEqual(modernCall.result.structuredContent);
    expect(modernText).not.toHaveProperty('collections');

    const legacyCall = await postJson(port, {
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'list_collections', arguments: {} },
    }, '2024-11-05');
    expect(legacyCall.result).not.toHaveProperty('structuredContent');
    expect(JSON.parse(legacyCall.result.content[0].text)).toMatchObject({
      collections: [],
      status: 'success',
    });
  });

  it('returns stable error data codes for missing run artifacts', async () => {
    const response = await postJson(port, {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'get_run_summary', arguments: { runId: 'missing-run' } },
    });

    expect(response.error).toMatchObject({
      code: -32603,
      data: { code: 'NOT_FOUND' },
    });
    expect(response.error.message).toContain('missing-run');
  });
});
