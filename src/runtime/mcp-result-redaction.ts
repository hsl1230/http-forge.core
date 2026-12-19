/**
 * MCP result-boundary redaction (C-01).
 *
 * Reuses the existing sensitive-data redactor; this module only maps result
 * shapes to the right redactor entry point. Execution continues to receive
 * real values — this projection runs only on the value returned to MCP clients.
 */

import {
  redactBody,
  redactCookies,
  redactHeaders,
  redactSensitiveText,
  redactUrl,
} from '../infrastructure/security/sensitive-data-redactor';

const HEADER_KEYS = new Set(['headers', 'requestHeaders', 'responseHeaders', 'header']);
const QUERY_KEYS = new Set(['query', 'queryParams', 'params']);
const BODY_KEYS = new Set(['body', 'requestBody', 'responseBody', 'content', 'payload']);
const COOKIE_KEYS = new Set(['cookies', 'setCookie', 'setCookies']);
const VARIABLE_KEYS = new Set(['variables', 'resolved', 'fileVariables', 'sessionOverrides', 'envVariables']);

function redactHeaderLike(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return redactHeaderValue(entry);
      const record = entry as Record<string, unknown>;
      const name = typeof record.key === 'string' ? record.key
        : typeof record.name === 'string' ? record.name : '';
      if (!name) return redactHeaderValue(entry);
      const redacted = redactHeaders({ [name]: String(record.value ?? '') });
      return { ...record, value: redacted[name] };
    });
  }
  return redactHeaders(value as Record<string, string | string[]>);
}

function redactHeaderValue(value: unknown): unknown {
  return typeof value === 'string' ? redactSensitiveText(value) : value;
}

function redactMapLike(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return redactValue(entry);
      const record = entry as Record<string, unknown>;
      const name = typeof record.key === 'string' ? record.key
        : typeof record.name === 'string' ? record.name : '';
      if (!name) return redactValue(entry);
      const redacted = redactBody({ [name]: record.value });
      return { ...record, value: redacted[name] };
    });
  }
  return redactBody(value);
}

function redactValue(value: unknown, key?: string): unknown {
  if (typeof value === 'string') {
    if (key && BODY_KEYS.has(key)) {
      const body = redactBody(value);
      return typeof body === 'string' ? redactSensitiveText(body) : body;
    }
    if (key && (key === 'url' || key === 'uri')) return redactSensitiveText(redactUrl(value));
    return redactSensitiveText(value);
  }
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    if (key && HEADER_KEYS.has(key)) return redactHeaderLike(value);
    if (key && QUERY_KEYS.has(key)) return redactMapLike(value);
    if (key && COOKIE_KEYS.has(key)) return redactCookies(value as Array<{ name?: string; value?: string }>);
    return value.map((item) => redactValue(item));
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return value;

  if (key && HEADER_KEYS.has(key)) return redactHeaderLike(value);
  if (key && QUERY_KEYS.has(key)) return redactMapLike(value);
  if (key && COOKIE_KEYS.has(key)) return redactCookies(value as Array<{ name?: string; value?: string }>);
  if (key && VARIABLE_KEYS.has(key)) return redactBody(value);
  if (key && BODY_KEYS.has(key)) return redactBody(value);

  const result: Record<string, unknown> = {};
  for (const [childKey, childValue] of Object.entries(value as Record<string, unknown>)) {
    result[childKey] = redactValue(childValue, childKey);
  }
  return result;
}

/** Redact secret-shaped data from a tool result before it crosses the MCP boundary. */
export function redactMcpResult<T>(result: T): T {
  return redactValue(result) as T;
}
