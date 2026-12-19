/**
 * Deterministic response-contract validation (D-04).
 * Reuses the existing JSON-schema validator; this module only locates the
 * OpenAPI response schema and shapes the bounded result.
 */

import * as fs from 'fs';
import { validateJsonSchema } from '../script/json-schema-validator';

export interface ContractValidationError {
  path: string;
  message: string;
}

export interface ContractValidationResult {
  valid: boolean;
  schemaPath?: string;
  errors: ContractValidationError[];
  truncated: boolean;
  totalErrors: number;
}

const MAX_ERRORS = 50;

function resolveLocalRef(root: Record<string, unknown>, schema: unknown, depth = 0): unknown {
  if (depth > 20 || !schema || typeof schema !== 'object') return schema;
  const record = schema as Record<string, unknown>;
  if (typeof record.$ref === 'string' && record.$ref.startsWith('#/')) {
    const parts = record.$ref.slice(2).split('/').map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
    let current: unknown = root;
    for (const part of parts) {
      if (!current || typeof current !== 'object') return schema;
      current = (current as Record<string, unknown>)[part];
    }
    return resolveLocalRef(root, current, depth + 1);
  }
  return schema;
}

function normalizePath(value: string): string {
  return value.replace(/\{\{[^}]+\}\}/g, '{p}').replace(/\{[^}]+\}/g, '{p}').replace(/\/+$/, '') || '/';
}

/** True when a concrete request path matches an OpenAPI path template. */
function matchesOpenApiPath(template: string, requestPath: string): boolean {
  const templateSegments = normalizePath(template).split('/').filter(Boolean);
  const requestSegments = normalizePath(requestPath).split('/').filter(Boolean);
  if (templateSegments.length !== requestSegments.length) return false;
  return templateSegments.every((segment, index) =>
    segment === '{p}' || segment === requestSegments[index]);
}

/** Find the success-response schema for a method/path in an OpenAPI document. */
export function findOpenApiResponseSchema(
  spec: Record<string, unknown>,
  method: string,
  requestPath: string,
  statusCode?: number,
): { schema?: Record<string, unknown>; schemaPath?: string; reason?: string } {
  const paths = (spec.paths ?? {}) as Record<string, Record<string, unknown>>;
  const wanted = normalizePath(requestPath);
  const entry = Object.entries(paths).find(([path]) =>
    normalizePath(path) === wanted || matchesOpenApiPath(path, requestPath));
  if (!entry) return { reason: `Path "${requestPath}" was not found in the OpenAPI spec.` };
  const operation = entry[1]?.[method.toLowerCase()] as Record<string, unknown> | undefined;
  if (!operation) return { reason: `Method ${method.toUpperCase()} was not found for path "${requestPath}".` };
  const responses = (operation.responses ?? {}) as Record<string, unknown>;
  const successKey = statusCode
    ? Object.keys(responses).find((key) => key === String(statusCode))
    : Object.keys(responses).find((key) => /^2\d\d$/.test(key)) ?? 'default';
  if (!successKey || !responses[successKey]) {
    return { reason: `No response schema for status ${statusCode ?? '2xx'} on ${method.toUpperCase()} ${requestPath}.` };
  }
  const response = responses[successKey] as Record<string, unknown>;
  const content = response.content as Record<string, { schema?: Record<string, unknown> }> | undefined;
  const media = content?.['application/json'] ?? content?.['*/*'] ?? Object.values(content ?? {})[0];
  if (!media?.schema) return { reason: `Response ${statusCode ?? successKey} has no JSON schema.` };
  const schema = resolveLocalRef(spec, media.schema) as Record<string, unknown>;
  return { schema, schemaPath: `paths.${entry[0]}.${method.toLowerCase()}.responses.${successKey}.content.application/json.schema` };
}

/** Validate a parsed/raw response body against a JSON schema, bounding errors. */
export function validateResponseAgainstSchema(
  responseBody: unknown,
  schema: Record<string, unknown>,
  schemaPath = 'schema',
): ContractValidationResult {
  let parsed = responseBody;
  if (typeof responseBody === 'string') {
    try {
      parsed = JSON.parse(responseBody);
    } catch {
      return {
        valid: false,
        schemaPath,
        errors: [{ path: '$', message: 'Response body is not valid JSON.' }],
        truncated: false,
        totalErrors: 1,
      };
    }
  }
  const rawErrors = validateJsonSchema(parsed, schema);
  const errors = rawErrors.slice(0, MAX_ERRORS).map((message) => {
    const colon = message.indexOf(':');
    return colon > 0
      ? { path: message.slice(0, colon), message: message.slice(colon + 1).trim() }
      : { path: '$', message };
  });
  return {
    valid: rawErrors.length === 0,
    schemaPath,
    errors,
    truncated: rawErrors.length > errors.length,
    totalErrors: rawErrors.length,
  };
}

/** Validate a response against an OpenAPI operation's success response schema. */
export function validateResponseAgainstSpec(
  spec: Record<string, unknown>,
  input: { method: string; path: string; responseBody: unknown; statusCode?: number },
): ContractValidationResult {
  const found = findOpenApiResponseSchema(spec, input.method, input.path, input.statusCode);
  if (!found.schema) {
    return {
      valid: false,
      errors: [{ path: '$', message: found.reason ?? 'Response schema could not be found.' }],
      truncated: false,
      totalErrors: 1,
    };
  }
  return validateResponseAgainstSchema(input.responseBody, found.schema, found.schemaPath);
}


/** Load an OpenAPI JSON or YAML document from disk. */
export async function loadOpenApiSpecFile(filePath: string): Promise<Record<string, unknown>> {
  const raw = fs.readFileSync(filePath, 'utf8');
  if (filePath.toLowerCase().endsWith('.json')) return JSON.parse(raw) as Record<string, unknown>;
  const { parse: parseYaml } = await import('yaml');
  return parseYaml(raw) as Record<string, unknown>;
}
