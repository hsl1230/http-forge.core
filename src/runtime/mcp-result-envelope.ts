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

/**
 * Add the common envelope keys to an existing tool result while keeping its
 * legacy top-level fields. Reserved envelope keys (`status`, `summary`, `data`,
 * `artifacts`, `warnings`, `truncated`, `nextActions`) take precedence at the
 * top level; the complete legacy payload is always preserved under `data`.
 * `status` describes the tool operation, never a domain outcome (e.g. an HTTP
 * status or a run's own state).
 */
export function withMcpResultEnvelope<
  TPayload extends object,
  TData = TPayload,
>(
  payload: TPayload,
  options: Omit<McpResultEnvelopeOptions<TData>, 'data'> & { data?: TData },
): Omit<TPayload, keyof McpResultEnvelope<TData>> & McpResultEnvelope<TData> {
  const envelope = createMcpResultEnvelope({
    ...options,
    data: (options.data ?? (payload as unknown as TData)) as TData,
  });
  return {
    ...payload,
    ...envelope,
  };
}
