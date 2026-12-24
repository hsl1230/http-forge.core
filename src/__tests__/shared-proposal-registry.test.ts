import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { describe, expect, it, vi } from 'vitest';
import { SharedProposalRegistry, proposalHashOf } from '../infrastructure/proposals/shared-proposal-registry';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import type { Collection } from '../types/collection';
import type { McpDispatchServices } from '../runtime/mcp-handlers/types';

function collection(): Collection {
  return {
    id: 'c1', name: 'Demo', description: '', version: 1,
    items: [
      { type: 'request', id: 'r1', name: 'Get User', method: 'GET', url: 'https://example.test/users/1' },
      { type: 'request', id: 'r2', name: 'Get User', method: 'GET', url: 'https://example.test/users/2' },
    ],
  } as unknown as Collection;
}

describe('C-04 shared AI proposal lifecycle', () => {
  it('lists, previews, claims, applies and rejects both registered kinds', () => {
    const registry = new SharedProposalRegistry();
    const assertion = registry.register({
      kind: 'assertion_repair',
      target: { collectionId: 'c1', requestId: 'r1' },
      preview: 'Rewrite post-response assertion',
      artifact: { script: 'pm.test("status", () => {});' },
      validation: { valid: true },
      evidence: ['response-status:200'],
      id: 'proposal-assertion-1',
    });
    const structural = registry.register({
      kind: 'structural_improvement',
      target: { collectionId: 'c1' },
      preview: 'Normalize duplicate names',
      artifact: [{ type: 'duplicate', targetId: 'r2' }],
    });

    expect(assertion.id).toBe('proposal-assertion-1');
    expect(proposalHashOf({
      kind: 'structural_improvement',
      target: { collectionId: 'c1' },
      preview: 'Normalize duplicate names',
      artifact: [{ type: 'duplicate', targetId: 'r2' }],
    })).toBe(structural.proposalHash);
    expect(registry.list()).toHaveLength(2);
    expect(registry.list({ kind: 'assertion_repair' }).map((p) => p.id)).toEqual(['proposal-assertion-1']);

    expect(registry.claim(assertion.id)?.state).toBe('applying');
    expect(registry.markApplied(assertion.id)?.state).toBe('applied');
    expect(registry.reject(structural.id, 'not needed')?.state).toBe('rejected');
    expect(registry.reject(structural.id)?.state).toBeUndefined();
    expect(registry.get(structural.id)).toMatchObject({ state: 'rejected', rejectionReason: 'not needed' });
  });

  it('registers and exposes a structural proposal through list/get/reject MCP tools', async () => {
    const registry = new SharedProposalRegistry();
    const events: unknown[] = [];
    const services = {
      collection: {} as McpDispatchServices['collection'],
      testSuite: {} as McpDispatchServices['testSuite'],
      environmentConfig: {} as McpDispatchServices['environmentConfig'],
      resultStorage: {} as McpDispatchServices['resultStorage'],
      proposalRegistry: registry,
      mcpMutationAuditLog: { append: async (event) => { events.push(event); } },
    } as McpDispatchServices;

    const suggest = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.suggestStructuralImprovements)!;
    const suggested = await suggest.handle({
      args: { collection: 'Demo' }, services, collections: [collection()],
    } as never) as Record<string, unknown>;
    expect(suggested.count).toBeGreaterThan(0);
    expect(suggested.proposalId).toBeTruthy();

    const list = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.listProposals)!;
    const listed = await list.handle({ args: {}, services } as never) as { proposals: Array<Record<string, unknown>> };
    expect(listed.proposals).toHaveLength(1);
    expect(listed.proposals[0]).toMatchObject({ id: suggested.proposalId, kind: 'structural_improvement', state: 'pending' });

    const get = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.getProposal)!;
    const preview = await get.handle({ args: { proposalId: suggested.proposalId }, services } as never) as Record<string, unknown>;
    expect(preview).toMatchObject({
      status: 'success',
      data: expect.objectContaining({ id: suggested.proposalId, preview: expect.stringContaining('Structural') }),
    });

    const reject = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.rejectProposal)!;
    const rejected = await reject.handle({
      args: { proposalId: suggested.proposalId, reason: 'not wanted' }, services,
    } as never) as Record<string, unknown>;
    expect(rejected).toMatchObject({ rejected: true, state: 'rejected' });
    expect(events).toEqual([expect.objectContaining({ tool: 'reject_proposal', reason: 'proposal-rejected' })]);
  });

  it('applies a structural proposal only with the exact pending proposal hash', async () => {
    const registry = new SharedProposalRegistry();
    const suggestions = [{ type: 'duplicate', targetId: 'r2', description: '', proposedValue: 'Get User 2' }];
    const proposal = registry.register({
      kind: 'structural_improvement',
      target: { collectionId: 'c1' },
      preview: 'Normalize duplicate names',
      artifact: suggestions,
    });
    const col = collection();
    const services = {
      collection: { saveCollection: vi.fn(async () => undefined) } as unknown as McpDispatchServices['collection'],
      testSuite: {} as McpDispatchServices['testSuite'],
      environmentConfig: {} as McpDispatchServices['environmentConfig'],
      resultStorage: {} as McpDispatchServices['resultStorage'],
      proposalRegistry: registry,
    } as McpDispatchServices;
    const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.applyStructuralImprovements)!;
    const preview = await handler.handle({
      args: { collection: 'Demo', improvements: suggestions, dryRun: true },
      services, collections: [col],
    } as never) as Record<string, unknown>;
    const previewHash = preview.previewHash as string;

    await expect(handler.handle({
      args: { collection: 'Demo', improvements: suggestions, proposalId: proposal.id, proposalHash: 'wrong', previewHash },
      services, collections: [col],
    } as never)).rejects.toThrow(/hash mismatch/);
    expect(registry.get(proposal.id)?.state).toBe('pending');

    const applied = await handler.handle({
      args: { collection: 'Demo', improvements: suggestions, proposalId: proposal.id, proposalHash: proposal.proposalHash, previewHash },
      services, collections: [col],
    } as never) as Record<string, unknown>;
    expect(applied.applied).toBeGreaterThan(0);
    expect(registry.get(proposal.id)?.state).toBe('applied');
  });
});

describe('shared proposal registry across processes', () => {
  function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 'hf-proposals-'));
  }

  it('sees a rejection made by another process and refuses to claim it', () => {
    const dir = tempDir();
    try {
      const mcp = new SharedProposalRegistry({ directory: dir });
      const proposal = mcp.register({
        kind: 'structural_improvement',
        target: { collectionId: 'c1' },
        preview: 'Rename duplicate',
        artifact: [{ type: 'rename', targetId: 'r2', proposedValue: 'Get User 2' }],
      });
      const cli = new SharedProposalRegistry({ directory: dir });
      expect(cli.reject(proposal.id, 'not wanted')?.state).toBe('rejected');

      expect(mcp.get(proposal.id)?.state).toBe('rejected');
      expect(mcp.claim(proposal.id)).toBeUndefined();
      expect(mcp.list({ state: 'pending' })).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('lists proposals another process registered after this one loaded', () => {
    const dir = tempDir();
    try {
      const cli = new SharedProposalRegistry({ directory: dir });
      const mcp = new SharedProposalRegistry({ directory: dir });
      const proposal = mcp.register({
        kind: 'structural_improvement',
        target: { collectionId: 'c1' },
        preview: 'Reorder',
        artifact: [],
      });
      expect(cli.list().map((p) => p.id)).toEqual([proposal.id]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps another live process\'s in-flight apply instead of resetting it to pending', () => {
    const dir = tempDir();
    try {
      const mcp = new SharedProposalRegistry({ directory: dir });
      const proposal = mcp.register({ kind: 'structural_improvement', target: { collectionId: 'c1' }, preview: 'x', artifact: [] });
      const cli = new SharedProposalRegistry({ directory: dir });
      expect(mcp.claim(proposal.id)?.state).toBe('applying');
      expect(cli.get(proposal.id)?.state).toBe('applying');
      expect(cli.claim(proposal.id)).toBeUndefined();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});