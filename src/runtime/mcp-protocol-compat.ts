/** Protocol-version helpers for the hand-rolled HTTP MCP adapters. */

import type { McpTool } from './mcp-tool-builder';
import { getMcpOutputSchema } from './mcp-output-schemas';
import { GENERIC_TOOL_NAMES } from './mcp-tool-names';

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
] as const;

export const MCP_OBJECT_OUTPUT_SCHEMA = {
  type: 'object',
  additionalProperties: true,
} as const;

const STRUCTURED_OUTPUT_TOOL_SUFFIXES: readonly string[] = Object.values(GENERIC_TOOL_NAMES);

/** Flat-mode dynamic run tools are named `<prefix>request__...` etc. */
const FLAT_DYNAMIC_TOOL_PATTERN = /(?:^|_)(?:request|collection|folder|suite)__/;

function matchesToolSuffix(toolName: string, suffix: string): boolean {
  return toolName === suffix || toolName.endsWith(`_${suffix}`);
}

export function negotiateMcpProtocolVersion(requested: unknown): string {
  if (typeof requested === 'string'
    && SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(requested as typeof SUPPORTED_MCP_PROTOCOL_VERSIONS[number])) {
    return requested;
  }
  return typeof requested === 'string' ? SUPPORTED_MCP_PROTOCOL_VERSIONS[0] : '2024-11-05';
}

export function supportsStructuredMcpOutput(protocolVersion: string | undefined): boolean {
  return protocolVersion === '2025-06-18' || protocolVersion === '2025-11-25';
}

export function hasStructuredMcpOutputSchema(toolName: string): boolean {
  return STRUCTURED_OUTPUT_TOOL_SUFFIXES.some((suffix) => matchesToolSuffix(toolName, suffix))
    || FLAT_DYNAMIC_TOOL_PATTERN.test(toolName);
}

/** Precise output schema for a structured-output tool, falling back to the generic object schema. */
export function getMcpToolOutputSchema(toolName: string): object | undefined {
  if (!hasStructuredMcpOutputSchema(toolName)) return undefined;
  return getMcpOutputSchema(toolName) ?? MCP_OBJECT_OUTPUT_SCHEMA;
}

export function filterMcpToolsForProtocol(tools: McpTool[], protocolVersion: string | undefined): McpTool[] {
  if (supportsStructuredMcpOutput(protocolVersion)) return tools;
  return tools.map(({ outputSchema: _outputSchema, ...tool }) => tool);
}
