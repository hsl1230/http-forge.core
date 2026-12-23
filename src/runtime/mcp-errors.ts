/** Stable machine-readable error categories shared by MCP adapters. */
export const MCP_ERROR_CODES = [
  'VALIDATION',
  'NOT_FOUND',
  'RUNNING',
  'PROVIDER_UNAVAILABLE',
  'NEEDS_APPROVAL',
  'TRUNCATED',
  'FORBIDDEN',
  'INTERNAL',
] as const;

export type McpErrorCode = typeof MCP_ERROR_CODES[number];

export class McpToolError extends Error {
  constructor(readonly code: McpErrorCode, message: string) {
    super(message);
    this.name = 'McpToolError';
  }
}

/** Map known legacy errors to a stable code while preserving their message. */
export function getMcpErrorCode(error: unknown): McpErrorCode {
  if (error instanceof McpToolError) return error.code;
  const message = error instanceof Error ? error.message : String(error);
  if (/^Bad request:/i.test(message)) return 'VALIDATION';
  if (/\b(required|missing|must be|invalid argument)\b/i.test(message)) return 'VALIDATION';
  if (/not found|does not exist|unknown tool/i.test(message)) return 'NOT_FOUND';
  if (/provider.*(unavailable|not configured)|no ai provider/i.test(message)) return 'PROVIDER_UNAVAILABLE';
  if (/forbidden|not allowed|permission|unauthorized/i.test(message)) return 'FORBIDDEN';
  if (/approval|approve/i.test(message)) return 'NEEDS_APPROVAL';
  return 'INTERNAL';
}
