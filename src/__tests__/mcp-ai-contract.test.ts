/**
 * The untrusted-advisor contract: preview-bound writes, one model-facing
 * boundary for every tool result, and a persisted proposal registry.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Collection } from '../types/collection';
import type { McpDispatchServices, McpMutationAuditEvent, McpToolContext } from '../runtime/mcp-handlers/types';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';
import { finalizeMcpResult } from '../runtime/mcp-dispatcher';
import { SharedProposalRegistry } from '../infrastructure/proposals/shared-proposal-registry';

function makeCollection(url = 'http://example.com/users/1'): Collection {
  return {
    id: 'c1',
    name: 'Demo Collection',
    description: '',
    items: [{
      type: 'request', id: 'r1', name: 'Get User', method: 'GET', url,
      headers: [], query: [], body: null, scripts: {},
    }],
    version: 1,
  } as unknown as Collection;
}

function makeContext(
  args: Record<string, unknown>,
  options: { col?: Collection; mutationPreview?: 'required' | 'optional'; script?: string } = {},
): McpToolContext & { events: McpMutationAuditEvent[] } {
  const col = options.col ?? makeCollection();
  const req = col.items[0] as any;
  const events: McpMutationAuditEvent[] = [];
  const services: McpDispatchServices = {
    collection: {
      getAllCollections: () => [col],
      getCollection: () => col,
      findRequest: () => req,
      getRequestDetail: () => req,
      getCollectionVariables: () => ({}),
      getRequestScript: () => options.script ?? '',
      updateRequest: vi.fn(async () => undefined),
      setRequestScript: vi.fn(async () => undefined),
    } as unknown as McpDispatchServices['collection'],
    testSuite: {} as McpDispatchServices['testSuite'],
    environmentConfig: {} as McpDispatchServices['environmentConfig'],
    resultStorage: {} as McpDispatchServices['resultStorage'],
    mcpMutationAuditLog: { append: async (event) => { events.push(event); } },
    ...(options.mutationPreview ? { mutationPreview: options.mutationPreview } : {}),
  };
  return {
    tool: GENERIC_TOOL_NAMES.updateRequest,
    args,
    services,
    runStore: new McpRunStore(),
    callbacks: {
      runRequest: async () => ({}), runFolder: async () => ({}),
      runCollection: async () => ({}), runSuite: async () => ({}),
    },
    collections: [col],
    events,
  };
}

const update = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.updateRequest)!;
const setScript = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.setRequestScript)!;
const baseArgs = { collection: 'Demo Collection', request: 'Get User', name: 'Get User v2' };

describe('preview-bound writes (Part 3)', () => {
  it('refuses an update without previewHash, writes nothing, and audits the refusal', async () => {
    const ctx = makeContext(baseArgs);
    await expect(update.handle(ctx)).rejects.toThrow(/Preview required: call update_request .*dryRun:true/);
    expect(ctx.services.collection.updateRequest).not.toHaveBeenCalled();
    expect(ctx.events).toEqual([expect.objectContaining({ type: 'apply_rejected', tool: 'update_request', reason: 'preview-required' })]);
  });

  it('applies when the previewHash from the dry run is passed back', async () => {
    const ctx = makeContext(baseArgs);
    const preview = await update.handle({ ...ctx, args: { ...baseArgs, dryRun: true } }) as Record<string, unknown>;
    await update.handle({ ...ctx, args: { ...baseArgs, previewHash: preview.previewHash } });
    expect(ctx.services.collection.updateRequest).toHaveBeenCalledTimes(1);
    expect(ctx.events).toEqual([expect.objectContaining({ type: 'apply', boundToPreview: true })]);
  });

  it('rejects a preview as stale when the target changed after review', async () => {
    const before = makeContext(baseArgs);
    const preview = await update.handle({ ...before, args: { ...baseArgs, dryRun: true } }) as Record<string, unknown>;

    // Same proposed change, but someone edited the request's URL in between.
    const after = makeContext(baseArgs, { col: makeCollection('http://example.com/users/2') });
    await expect(update.handle({ ...after, args: { ...baseArgs, previewHash: preview.previewHash } }))
      .rejects.toThrow(/Preview is stale/);
    expect(after.services.collection.updateRequest).not.toHaveBeenCalled();
    expect(after.events).toEqual([expect.objectContaining({ reason: 'stale-preview' })]);
  });

  it('accepts an unbound write only when the host opts into mutationPreview "optional"', async () => {
    const ctx = makeContext(baseArgs, { mutationPreview: 'optional' });
    await update.handle(ctx);
    expect(ctx.services.collection.updateRequest).toHaveBeenCalledTimes(1);
    expect(ctx.events).toEqual([expect.objectContaining({ type: 'apply', boundToPreview: false })]);
  });

  it('treats writing a script into an empty slot as additive, but replacing one needs a preview', async () => {
    const args = { collection: 'Demo Collection', request: 'Get User', phase: 'post-response', script: 'pm.test("ok", () => {});' };
    const empty = makeContext(args);
    await setScript.handle({ ...empty, tool: GENERIC_TOOL_NAMES.setRequestScript });
    expect(empty.services.collection.setRequestScript).toHaveBeenCalledTimes(1);

    const existing = makeContext(args, { script: 'pm.test("old", () => {});' });
    await expect(setScript.handle({ ...existing, tool: GENERIC_TOOL_NAMES.setRequestScript }))
      .rejects.toThrow(/Preview required: call set_request_script/);
    expect(existing.services.collection.setRequestScript).not.toHaveBeenCalled();
  });
});

describe('finalizeMcpResult: one boundary for every tool (Parts 1-2)', () => {
  it('redacts secrets and enforces the byte budget for a flat-mode run result', () => {
    const raw = {
      status: 'success',
      summary: 'ran',
      headers: { Authorization: 'Bearer abc.def.ghi', 'content-type': 'application/json' },
      body: 'x'.repeat(200_000),
    };
    const out = finalizeMcpResult('request__c1__r1', {}, raw, { maxBytes: 8192 }) as Record<string, any>;
    const text = JSON.stringify(out);
    expect(text).not.toContain('abc.def.ghi');
    expect(Buffer.byteLength(text, 'utf8')).toBeLessThanOrEqual(8192);
    expect(out.truncated).toBe(true);
    expect(out.nextActions).toEqual([expect.objectContaining({ tool: 'request__c1__r1', args: { detail: 'summary' } })]);
    // The caller's object is never mutated.
    expect(raw.headers.Authorization).toBe('Bearer abc.def.ghi');
  });

  it('returns small results unchanged apart from redaction', () => {
    const out = finalizeMcpResult('list_collections', {}, { status: 'success', collections: [{ name: 'Demo' }] });
    expect(out).toEqual({ status: 'success', collections: [{ name: 'Demo' }] });
  });
});

describe('persisted proposal registry (Part 4)', () => {
  const dirs: string[] = [];
  afterEach(() => { for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true }); });
  const tempDir = () => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-proposals-')); dirs.push(dir); return dir; };

  it('survives a restart with its state, and resumes an interrupted apply as pending', () => {
    const directory = tempDir();
    const first = new SharedProposalRegistry({ directory });
    const kept = first.register({ kind: 'assertion_repair', target: { requestId: 'r1' }, preview: 'p1', artifact: { a: 1 } });
    const rejected = first.register({ kind: 'assertion_repair', target: { requestId: 'r2' }, preview: 'p2', artifact: { a: 2 } });
    const interrupted = first.register({ kind: 'structural_improvement', target: { collectionId: 'c1' }, preview: 'p3', artifact: [] });
    first.reject(rejected.id, 'not wanted');
    first.claim(interrupted.id);

    const second = new SharedProposalRegistry({ directory });
    expect(second.get(kept.id)).toMatchObject({ state: 'pending', proposalHash: kept.proposalHash });
    expect(second.get(rejected.id)).toMatchObject({ state: 'rejected', rejectionReason: 'not wanted' });
    expect(second.get(interrupted.id)?.state).toBe('pending');

    // New ids never collide with loaded ones.
    const next = second.register({ kind: 'assertion_repair', target: { requestId: 'r1' }, preview: 'p1', artifact: { a: 1 } });
    expect(next.id).not.toBe(kept.id);
  });

  it('skips corrupt and future-version files instead of failing', () => {
    const directory = tempDir();
    fs.writeFileSync(path.join(directory, 'broken.json'), '{ not json');
    fs.writeFileSync(path.join(directory, 'future.json'), JSON.stringify({ schemaVersion: 99, record: { id: 'x' } }));
    expect(new SharedProposalRegistry({ directory }).list()).toEqual([]);
  });
});
