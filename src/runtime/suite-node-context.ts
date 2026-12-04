/**
 * Shared helpers for converting execution results into script contexts.
 * Kept out of the suite executor so it only orchestrates flow.
 */
import type { ExecutionResult } from '../types/types';
import type { ResponseContext } from '../infrastructure/script/interfaces';

export function toStringHeaders(
  headers: Record<string, string | string[]> | undefined
): Record<string, string> {
  if (!headers) return {};
  const output: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    output[key] = Array.isArray(value) ? value.join('; ') : String(value);
  }
  return output;
}

export function toResponseContext(result: ExecutionResult): ResponseContext {
  return {
    executedRequest: result.executedRequest,
    status: result.response?.status ?? 0,
    statusText: result.response?.statusText ?? '',
    headers: toStringHeaders(result.response?.headers as Record<string, string | string[]> | undefined),
    body: result.response?.body,
    cookies: result.response?.cookies,
    responseTime: result.duration,
    responseSize:
      typeof result.response?.body === 'string'
        ? Buffer.byteLength(result.response.body, 'utf8')
        : 0,
  };
}
