/**
 * MCP AI handler dispatch safety net.
 *
 * Exercises the `suggest_assertions` and `explain_failure` handlers end-to-end
 * through the registry (no real LLM in the heuristic path; a fake provider
 * covers the AI path) so the upcoming `mcp-handlers/ai.ts` refactor cannot
 * silently break their contracts.
 */

import { describe, expect, it } from 'vitest';

import type { Collection, CollectionRequestItem } from '../types/collection';
import type { IAiProvider } from '../infrastructure/ai/ai-provider';
import type { McpDispatchServices, McpToolContext } from '../runtime/mcp-handlers/types';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';
import { McpRunStore } from '../runtime/mcp-run-store';

function makeCollection(): Collection {
    const req: CollectionRequestItem = {
        type: 'request',
        id: 'r1',
        name: 'Get User',
        method: 'GET',
        url: 'http://example.com/users/1',
        headers: [],
        query: [],
        body: null,
        scripts: {},
    } as unknown as CollectionRequestItem;
    return {
        id: 'c1',
        name: 'Demo Collection',
        description: '',
        items: [req],
        version: 1,
    } as unknown as Collection;
}

function makeServices(aiProvider?: IAiProvider): McpDispatchServices {
    const col = makeCollection();
    const req = (col.items[0] as CollectionRequestItem);
    return {
        collection: {
            getAllCollections: () => [col],
            getCollection: () => col,
            findRequest: () => req,
            getRequestDetail: () => req,
            getCollectionVariables: () => ({}),
            getRequestScript: () => `pm.test('old status', () => { pm.response.to.have.status(201); });`,
        } as unknown as McpDispatchServices['collection'],
        testSuite: {} as McpDispatchServices['testSuite'],
        environmentConfig: {} as McpDispatchServices['environmentConfig'],
        resultStorage: {} as McpDispatchServices['resultStorage'],
        workspaceFolder: undefined,
        aiProvider,
    };
}

function makeContext(tool: string, args: Record<string, unknown>, aiProvider?: IAiProvider): McpToolContext {
    const col = makeCollection();
    return {
        tool: tool as McpToolContext['tool'],
        args,
        services: makeServices(aiProvider),
        runStore: new McpRunStore(),
        callbacks: {
            runRequest: async () => ({}),
            runFolder: async () => ({}),
            runCollection: async () => ({}),
            runSuite: async () => ({}),
        },
        collections: [col],
    };
}

describe('MCP AI handlers — suggest_assertions', () => {
    it('heuristic path returns suggestions without an AI provider', async () => {
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.suggestAssertions)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.suggestAssertions, {
            collection: 'Demo Collection',
            request: 'Get User',
        });
        const result = await handler.handle(ctx) as { source: string; suggestions: unknown[]; request: string };
        expect(result.request).toBe('Get User');
        expect(result.source).toBe('heuristic');
        expect(Array.isArray(result.suggestions)).toBe(true);
    });

    it('AI path is used when the provider returns valid JSON', async () => {
        const provider: IAiProvider = {
            complete: async () => JSON.stringify([{ snippet: 'pm.test("ok", () => pm.expect(true).to.be.true);', rationale: 'r' }]),
        };
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.suggestAssertions)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.suggestAssertions, {
            collection: 'Demo Collection',
            request: 'Get User',
        }, provider);
        const result = await handler.handle(ctx) as { source: string; suggestions: unknown[] };
        expect(result.source).toBe('ai');
        expect(result.suggestions.length).toBeGreaterThan(0);
    });

    it('falls back to heuristics when the provider returns invalid JSON', async () => {
        const provider: IAiProvider = { complete: async () => 'not json' };
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.suggestAssertions)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.suggestAssertions, {
            collection: 'Demo Collection',
            request: 'Get User',
        }, provider);
        const result = await handler.handle(ctx) as { source: string };
        expect(result.source).toBe('heuristic');
    });
});

describe('MCP AI handlers — explain_failure', () => {
    it('returns a diagnosis without an AI provider', async () => {
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.explainFailure)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.explainFailure, {
            collection: 'Demo Collection',
            request: 'Get User',
            responseStatus: 404,
        });
        const result = await handler.handle(ctx);
        expect(result).toBeTruthy();
    });
});

describe('MCP AI handlers — heal_assertions', () => {
    it('includes a validated repair draft when draft=true and a provider is configured', async () => {
        let prompt = '';
        const provider: IAiProvider = {
            complete: async (request) => {
                prompt = request;
                return JSON.stringify({
                    script: `pm.test('status is 200', () => { pm.response.to.have.status(200); });`,
                    rationale: 'observed 200',
                });
            },
        };
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.healAssertions)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.healAssertions, {
            collection: 'Demo Collection',
            request: 'Get User',
            draft: true,
        }, provider);
        const run = ctx.runStore.create('Demo Suite', 1);
        run.status = 'completed';
        run.failedRequests = [{
            requestId: 'r1',
            name: 'Get User',
            status: 200,
            body: { id: 7, name: 'Ada' },
            failedTests: [{ name: 'old status assertion' }],
        }];
        ctx.args.runId = run.id;

        const result = await handler.handle(ctx) as {
            task: {
                repairDraft?: {
                    valid?: boolean;
                    script?: string;
                    warnings?: string[];
                    proposalId?: string;
                    proposalHash?: string;
                    approvalRequired?: boolean;
                    beforeEvidence?: { status?: number; failedAssertions: string[] };
                };
                instructions: string[];
            };
        };
        expect(result.task.repairDraft?.valid).toBe(true);
        expect(result.task.repairDraft?.script).toContain('status is 200');
        expect(result.task.repairDraft?.warnings?.join(' ')).toContain('observed 200');
        expect(result.task.repairDraft?.proposalId).toBeTruthy();
        expect(result.task.repairDraft?.proposalHash).toMatch(/^[a-f0-9]{64}$/);
        expect(result.task.repairDraft?.approvalRequired).toBe(true);
        expect(result.task.repairDraft?.beforeEvidence).toMatchObject({
            status: 200,
            failedAssertions: ['old status assertion'],
        });
        expect(prompt).toContain('"status":200');
        expect(prompt).toContain('"body":"{\\"id\\":7,\\"name\\":\\"Ada\\"}"');
        expect(result.task.instructions.join(' ')).toContain('explicit user approval');
        expect(result.task.instructions.join(' ')).not.toContain('immediately');
    });

    it('does not call the provider unless draft=true', async () => {
        let calls = 0;
        const provider: IAiProvider = {
            complete: async () => {
                calls++;
                return '{}';
            },
        };
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.healAssertions)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.healAssertions, {
            collection: 'Demo Collection',
            request: 'Get User',
        }, provider);

        const result = await handler.handle(ctx) as { task: { repairDraft?: unknown } };
        expect(calls).toBe(0);
        expect(result.task.repairDraft).toBeUndefined();
    });

    it('builds a deterministic draft from a recorded successful response when no provider is configured', async () => {
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.healAssertions)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.healAssertions, {
            collection: 'Demo Collection',
            request: 'Get User',
            draft: true,
        });
        const run = ctx.runStore.create('Demo Suite', 1);
        run.status = 'completed';
        run.failedRequests = [{
            requestId: 'r1',
            name: 'Get User',
            status: 200,
            headers: { 'content-type': 'application/json' },
            body: '{"id":7,"name":"Ada"}',
            failedTests: [{ name: 'old status assertion' }],
        }];
        ctx.args.runId = run.id;

        const result = await handler.handle(ctx) as {
            task: {
                repairDraft?: {
                    valid?: boolean;
                    script?: string;
                    warnings?: string[];
                    proposalId?: string;
                    proposalHash?: string;
                    approvalRequired?: boolean;
                    beforeEvidence?: { status?: number; failedAssertions: string[] };
                };
            };
        };

        expect(result.task.repairDraft?.valid).toBe(true);
        expect(result.task.repairDraft?.script).toContain('status(200)');
        expect(result.task.repairDraft?.script).toContain('Response has');
        expect(result.task.repairDraft?.warnings?.join(' ')).toContain('deterministically');
        expect(result.task.repairDraft?.approvalRequired).toBe(true);
        expect(result.task.repairDraft?.proposalId).toBeTruthy();
        expect(result.task.repairDraft?.proposalHash).toMatch(/^[a-f0-9]{64}$/);
        expect(result.task.repairDraft?.beforeEvidence).toMatchObject({
            status: 200,
            failedAssertions: ['old status assertion'],
        });
    });

    it('reports why deterministic repair is unavailable for an observed error response without a provider', async () => {
        const handler = GENERIC_TOOL_REGISTRY.get(GENERIC_TOOL_NAMES.healAssertions)!;
        const ctx = makeContext(GENERIC_TOOL_NAMES.healAssertions, {
            collection: 'Demo Collection',
            request: 'Get User',
            draft: true,
        });
        const run = ctx.runStore.create('Demo Suite', 1);
        run.status = 'completed';
        run.failedRequests = [{
            requestId: 'r1',
            name: 'Get User',
            status: 500,
            headers: { 'content-type': 'application/json' },
            body: '{"error":"upstream failure"}',
            failedTests: [{ name: 'status is 200' }],
        }];
        ctx.args.runId = run.id;

        const result = await handler.handle(ctx) as {
            task: { repairDraft?: { error?: string; proposalId?: string; script?: string } };
        };

        expect(result.task.repairDraft?.error).toContain('No AI provider is configured');
        expect(result.task.repairDraft?.error).toContain('HTTP 500');
        expect(result.task.repairDraft?.proposalId).toBeUndefined();
        expect(result.task.repairDraft?.script).toBeUndefined();
    });
});
