/**
 * MCP tool contract — safety net for the upcoming `mcp-tool-schemas.ts` and
 * `mcp-handlers/ai.ts` refactors.
 *
 * Asserts that every tool advertised by `buildGenericTools` has a registered
 * handler and a valid input schema, and that every registered handler name is
 * one of the known generic tool constants.
 */

import { describe, expect, it } from 'vitest';
import { buildGenericTools } from '../runtime/mcp-tool-schemas';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { GENERIC_TOOL_REGISTRY } from '../runtime/mcp-handlers/registry';

describe('MCP tool contract', () => {
    const tools = buildGenericTools('', ['Col'], ['Suite']);

    it('advertises a non-empty, unique set of tools', () => {
        expect(tools.length).toBeGreaterThan(0);
        const names = tools.map((t) => t.name);
        expect(new Set(names).size).toBe(names.length);
    });

    it('every advertised tool has a non-empty description and an object input schema', () => {
        for (const tool of tools) {
            expect(tool.description.length).toBeGreaterThan(10);
            expect(tool.inputSchema).toMatchObject({ type: 'object' });
            expect(tool.inputSchema).toHaveProperty('properties');
        }
    });

    it('every advertised tool has a registered handler', () => {
        const registered = new Set<string>(GENERIC_TOOL_REGISTRY.keys());
        for (const tool of tools) {
            expect(registered.has(tool.name)).toBe(true);
        }
    });

    it('advertises bounded waiting for all four run tools and paging for diagnosis', () => {
        const runToolNames = [
            GENERIC_TOOL_NAMES.runRequest,
            GENERIC_TOOL_NAMES.runFolder,
            GENERIC_TOOL_NAMES.runCollection,
            GENERIC_TOOL_NAMES.runSuite,
        ];
        for (const name of runToolNames) {
            const waitMs = tools.find((tool) => tool.name === name)?.inputSchema.properties as Record<string, unknown>;
            expect(waitMs.waitMs).toMatchObject({ type: 'integer', minimum: 0, maximum: 10000 });
        }
        const diagnosisProperties = tools.find((tool) => tool.name === GENERIC_TOOL_NAMES.diagnoseRun)?.inputSchema.properties as Record<string, unknown>;
        expect(diagnosisProperties.offset).toMatchObject({ type: 'integer', minimum: 0 });
        expect(diagnosisProperties.limit).toMatchObject({ type: 'integer', minimum: 1, maximum: 50 });
    });

    it('every registered handler name is a known generic tool constant', () => {
        const known = new Set(Object.values(GENERIC_TOOL_NAMES));
        const handlers = new Set(GENERIC_TOOL_REGISTRY.values());
        for (const handler of handlers) {
            for (const name of handler.toolNames) {
                expect(known.has(name)).toBe(true);
            }
        }
    });

    it('every handler is registered under each of its toolNames', () => {
        for (const handler of new Set(GENERIC_TOOL_REGISTRY.values())) {
            for (const name of handler.toolNames) {
                expect(GENERIC_TOOL_REGISTRY.get(name)).toBe(handler);
            }
        }
    });
});
