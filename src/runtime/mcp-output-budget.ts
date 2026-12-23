/**
 * Shared bounded-output controls (B-03) for MCP results.
 *
 * `detail: "summary"` is an explicit, opt-in projection that replaces heavy
 * payload fields (bodies, headers, result lists, diffs) with compact markers.
 * `applyMcpOutputBudget` enforces a byte ceiling; it never silently clips —
 * overflow is marked with `truncated: true`, `budget`, and a warning.
 */

export const MCP_DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024;

const HEAVY_KEYS = new Set([
  'body', 'requestBody', 'responseBody', 'headers', 'requestHeaders', 'responseHeaders',
  'consoleOutput', 'results', 'failedRequests', 'diff', 'queries', 'cookies',
  'scripts',
]);

export interface McpOutputBudget {
  maxBytes: number;
  bytes: number;
  truncated: boolean;
}

function bytesOf(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

function cloneJson<T>(value: T): T {
  try {
    return JSON.parse(JSON.stringify(value)) as T;
  } catch {
    return value;
  }
}

function truncateString(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  return `${value.slice(0, maxChars)}… [truncated ${value.length - maxChars} chars]`;
}

function shrink(value: unknown, maxString: number, maxArray: number): unknown {
  if (typeof value === 'string') return truncateString(value, maxString);
  if (Array.isArray(value)) {
    const shown = value.slice(0, maxArray).map((item) => shrink(item, maxString, maxArray));
    if (value.length > maxArray) {
      return [...shown, { omitted: value.length - maxArray, total: value.length }];
    }
    return shown;
  }
  if (value !== null && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const result: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      result[key] = shrink(child, maxString, maxArray);
    }
    return result;
  }
  return value;
}

/** Apply a result-level detail projection without mutating the caller's value. */
export function applyMcpDetailProjection<T>(result: T, detail: unknown): T {
  if (detail !== 'summary') return result;
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const prototype = Object.getPrototypeOf(result);
  if (prototype !== Object.prototype && prototype !== null) return result;
  const out: Record<string, unknown> = { ...(result as Record<string, unknown>) };
  let omitted = false;
  for (const [key, value] of Object.entries(out)) {
    if (!HEAVY_KEYS.has(key) || value === undefined) continue;
    omitted = true;
    if (Array.isArray(value)) {
      out[key] = { omitted: true, kind: 'array', total: value.length };
    } else if (value !== null && typeof value === 'object') {
      out[key] = { omitted: true, kind: 'object', keys: Object.keys(value as Record<string, unknown>).slice(0, 20) };
    } else {
      out[key] = { omitted: true, kind: 'value', length: typeof value === 'string' ? value.length : undefined };
    }
  }
  if (omitted) {
    out.truncated = true;
    out.detail = 'summary';
    out.warnings = Array.isArray(out.warnings) ? out.warnings : [];
  }
  return out as T;
}

/**
 * Enforce a byte ceiling on an MCP result. Returns the original value when it
 * is already within budget; otherwise returns a bounded copy with explicit
 * truncation metadata and a warning.
 */
export function applyMcpOutputBudget<T>(result: T, maxBytes = MCP_DEFAULT_MAX_OUTPUT_BYTES): T {
  const initialBytes = bytesOf(result);
  if (initialBytes <= maxBytes) return result;

  let bounded: unknown = cloneJson(result);
  if (bounded !== null && typeof bounded === 'object' && !Array.isArray(bounded)) {
    (bounded as Record<string, unknown>).truncated = true;
    const warnings = (bounded as Record<string, unknown>).warnings;
    if (!Array.isArray(warnings)) (bounded as Record<string, unknown>).warnings = [];
    ((bounded as Record<string, unknown>).warnings as unknown[]).push(
      `Result exceeded the ${maxBytes}-byte MCP output budget and was truncated.`,
    );
  }

  let maxString = 4096;
  let maxArray = 100;
  for (let pass = 0; pass < 10 && bytesOf(bounded) > maxBytes; pass++) {
    bounded = shrink(bounded, maxString, maxArray);
    maxString = Math.max(256, Math.floor(maxString / 2));
    maxArray = Math.max(5, Math.floor(maxArray / 2));
  }

  if (bytesOf(bounded) > maxBytes && bounded !== null && typeof bounded === 'object' && !Array.isArray(bounded)) {
    const source = bounded as Record<string, unknown>;
    const minimal: Record<string, unknown> = {
      ...(typeof source.status === 'string' ? { status: source.status } : {}),
      ...(typeof source.summary === 'string' ? { summary: truncateString(source.summary, 2000) } : {}),
      data: {
        omitted: true,
        message: `Full result exceeded the ${maxBytes}-byte MCP output budget.`,
        keys: Object.keys(source).slice(0, 30),
      },
      artifacts: [],
      warnings: ['Result exceeded the MCP output budget and was reduced to a minimal envelope.'],
      truncated: true,
      nextActions: [],
    };
    bounded = minimal;
  }

  return bounded as T;
}

/** Return the budget metadata to attach to a result (used by handlers/tests). */
export function mcpOutputBudget(value: unknown, maxBytes = MCP_DEFAULT_MAX_OUTPUT_BYTES): McpOutputBudget {
  const bytes = bytesOf(value);
  return { maxBytes, bytes, truncated: bytes > maxBytes };
}
