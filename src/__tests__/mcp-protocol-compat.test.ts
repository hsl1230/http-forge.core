import { describe, expect, it } from 'vitest';
import { buildMcpToolList } from '../runtime/mcp-tool-builder';
import {
  filterMcpToolsForProtocol,
  negotiateMcpProtocolVersion,
  supportsStructuredMcpOutput,
} from '../runtime/mcp-protocol-compat';
import type { McpConfig } from '../infrastructure/config';

describe('MCP structured output compatibility', () => {
  it('negotiates known revisions and falls back for unsupported requests', () => {
    expect(negotiateMcpProtocolVersion('2024-11-05')).toBe('2024-11-05');
    expect(negotiateMcpProtocolVersion('2025-06-18')).toBe('2025-06-18');
    expect(negotiateMcpProtocolVersion('2026-99-99')).toBe('2025-11-25');
    expect(negotiateMcpProtocolVersion(undefined)).toBe('2024-11-05');
  });

  it('removes output schemas for revisions predating structured tool output', () => {
    const tools = buildMcpToolList([], [], { toolMode: 'drilldown' } as McpConfig);
    const legacyTools = filterMcpToolsForProtocol(tools, '2025-03-26');
    const modernTools = filterMcpToolsForProtocol(tools, '2025-06-18');
    const legacyDiagnosis = legacyTools.find((tool) => tool.name === 'diagnose_run');
    const modernDiagnosis = modernTools.find((tool) => tool.name === 'diagnose_run');

    expect(supportsStructuredMcpOutput('2025-03-26')).toBe(false);
    expect(legacyDiagnosis).not.toHaveProperty('outputSchema');
    expect(modernDiagnosis?.outputSchema).toMatchObject({ type: 'object', additionalProperties: true });
    expect(modernTools.find((tool) => tool.name === 'run_suite')?.outputSchema).toMatchObject({ type: 'object' });
    expect(modernTools.find((tool) => tool.name === 'compare_runs')?.outputSchema).toMatchObject({ type: 'object' });
  });
});
