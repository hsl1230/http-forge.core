/** Additive result contract for MCP handlers using the agent-native envelope. */

export type McpOperationStatus = 'success' | 'running' | 'error';

export interface McpNextAction {
  tool: string;
  args: Record<string, unknown>;
  why: string;
}

export interface McpResultEnvelopeOptions<TData> {
  status?: McpOperationStatus;
  summary: string;
  data: TData;
  artifacts?: Array<Record<string, unknown>>;
  warnings?: string[];
  truncated?: boolean;
  nextActions?: McpNextAction[];
}

export interface McpResultEnvelope<TData> {
  status: McpOperationStatus;
  summary: string;
  data: TData;
  artifacts: Array<Record<string, unknown>>;
  warnings: string[];
  truncated: boolean;
  nextActions: McpNextAction[];
}

/** Build a predictable, additive response envelope for MCP clients. */
export function createMcpResultEnvelope<TData>(
  options: McpResultEnvelopeOptions<TData>,
): McpResultEnvelope<TData> {
  return {
    status: options.status ?? 'success',
    summary: options.summary,
    data: options.data,
    artifacts: options.artifacts ?? [],
    warnings: options.warnings ?? [],
    truncated: options.truncated ?? false,
    nextActions: options.nextActions ?? [],
  };
}
