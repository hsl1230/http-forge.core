/** Builds bounded, value-safe evidence records from failed request summaries. */

import { redactUrl } from '../security/sensitive-data-redactor';

const MAX_SHAPE_ENTRIES = 32;
const MAX_SHAPE_DEPTH = 4;
const MAX_TEXT_CHARS = 160;
const MAX_URL_CHARS = 512;
const MAX_EVIDENCE_PAGE_CHARS = 48_000;

export interface RunFailureEvidenceInput {
  requestId: string;
  name: string;
  iteration?: number;
  method?: string;
  url?: string;
  requestHeaders?: Record<string, unknown>;
  requestBody?: unknown;
  status?: number;
  duration?: string | number;
  headers?: Record<string, unknown>;
  body?: unknown;
  failedTests?: Array<{ name?: string }>;
}

export interface RunBodyShapeExcerpt {
  fields: Array<{ path: string; type: string }>;
  truncated: boolean;
}

export interface RunFailureEvidence {
  evidenceId: string;
  requestId: string;
  requestName: string;
  iteration: number;
  request: {
    method?: string;
    url?: string;
    headers: { names: string[]; truncated: boolean; total: number };
    body?: RunBodyShapeExcerpt;
  };
  response: {
    status?: number;
    duration?: string | number;
    headers: { names: string[]; truncated: boolean; total: number };
    body?: RunBodyShapeExcerpt;
  };
  failedAssertions: { names: string[]; truncated: boolean; total: number };
  truncated: boolean;
  truncatedFields: string[];
}

function boundedText(value: string, maxLength = MAX_TEXT_CHARS): { value: string; truncated: boolean } {
  if (value.length <= maxLength) return { value, truncated: false };
  return { value: `${value.slice(0, maxLength - 1)}…`, truncated: true };
}

function shortHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function bodyValue(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function valueType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'string') return 'string';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'object') return 'object';
  return typeof value;
}

function bodyShape(value: unknown): RunBodyShapeExcerpt {
  const root = bodyValue(value);
  const fields: RunBodyShapeExcerpt['fields'] = [];
  let truncated = false;

  function visit(current: unknown, path: string, depth: number): void {
    if (fields.length >= MAX_SHAPE_ENTRIES) {
      truncated = true;
      return;
    }
    if (depth >= MAX_SHAPE_DEPTH && current !== null && typeof current === 'object') {
      addField(path, `${valueType(current)} (depth limit)`);
      truncated = true;
      return;
    }
    if (Array.isArray(current)) {
      if (current.length === 0) addField(path, 'array (empty)');
      else visit(current[0], `${path}[0]`, depth + 1);
      if (current.length > 1) truncated = true;
      return;
    }
    if (current !== null && typeof current === 'object') {
      const entries = Object.entries(current as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
      if (entries.length === 0) addField(path, 'object (empty)');
      for (const [key, child] of entries) {
        if (fields.length >= MAX_SHAPE_ENTRIES) {
          truncated = true;
          break;
        }
        visit(child, path === '$' ? `$.${key}` : `${path}.${key}`, depth + 1);
      }
      return;
    }
    addField(path, valueType(current));
  }

  function addField(path: string, type: string): void {
    const boundedPath = boundedText(path);
    if (boundedPath.truncated) truncated = true;
    fields.push({ path: boundedPath.value, type });
  }

  if (root === undefined) return { fields, truncated: false };
  if (typeof root === 'string') {
    return { fields: [{ path: '$', type: `text (${root.length} chars)` }], truncated: false };
  }
  visit(root, '$', 0);
  return { fields, truncated };
}

function headerNames(headers: Record<string, unknown> | undefined): RunFailureEvidence['request']['headers'] {
  const names = Object.keys(headers ?? {}).sort((a, b) => a.localeCompare(b));
  const shown = names.slice(0, 32).map((name) => boundedText(name));
  return {
    names: shown.map(({ value }) => value),
    truncated: names.length > 32 || shown.some(({ truncated }) => truncated),
    total: names.length,
  };
}

/** Convert a run failure into a deterministic evidence record with no body values. */
export function buildRunFailureEvidence(input: RunFailureEvidenceInput): RunFailureEvidence {
  const iteration = input.iteration ?? 1;
  const requestName = boundedText(input.name);
  const requestUrl = input.url ? boundedText(redactUrl(input.url), MAX_URL_CHARS) : undefined;
  const requestId = boundedText(input.requestId, 128);
  const method = input.method ? boundedText(input.method) : undefined;
  const duration = typeof input.duration === 'string' ? boundedText(input.duration) : undefined;
  const assertionNames = (input.failedTests ?? []).map((test) =>
    typeof test.name === 'string' ? boundedText(test.name) : undefined,
  ).filter((name): name is { value: string; truncated: boolean } => name !== undefined);
  const truncatedFields = [
    ...(requestName.truncated ? ['requestName'] : []),
    ...(requestUrl?.truncated ? ['request.url'] : []),
    ...(requestId.truncated ? ['requestId'] : []),
    ...(method?.truncated ? ['request.method'] : []),
    ...(duration?.truncated ? ['response.duration'] : []),
    ...(assertionNames.some(({ truncated }) => truncated) ? ['failedAssertions.names'] : []),
  ];
  const requestHeaders = headerNames(input.requestHeaders);
  const responseHeaders = headerNames(input.headers);
  if (requestHeaders.truncated) truncatedFields.push('request.headers');
  if (responseHeaders.truncated) truncatedFields.push('response.headers');
  const requestBody = input.requestBody === undefined ? undefined : bodyShape(input.requestBody);
  const responseBody = input.body === undefined ? undefined : bodyShape(input.body);
  if (requestBody?.truncated) truncatedFields.push('request.body.shape');
  if (responseBody?.truncated) truncatedFields.push('response.body.shape');
  const assertionTruncated = assertionNames.length > 20;
  if (assertionTruncated) truncatedFields.push('failedAssertions');
  const failedAssertions = {
    names: assertionNames.slice(0, 20).map(({ value }) => value),
    truncated: assertionTruncated,
    total: assertionNames.length,
  };
  return {
    evidenceId: `ev_${encodeURIComponent(input.requestId.slice(0, 24))}_${shortHash(input.requestId)}_${iteration}`,
    requestId: requestId.value,
    requestName: requestName.value,
    iteration,
    request: {
      ...(method ? { method: method.value } : {}),
      ...(requestUrl ? { url: requestUrl.value } : {}),
      headers: requestHeaders,
      ...(requestBody ? { body: requestBody } : {}),
    },
    response: {
      ...(typeof input.status === 'number' ? { status: input.status } : {}),
      ...(input.duration !== undefined ? { duration: duration?.value ?? input.duration } : {}),
      headers: responseHeaders,
      ...(responseBody ? { body: responseBody } : {}),
    },
    failedAssertions,
    truncated: truncatedFields.length > 0,
    truncatedFields,
  };
}

/** Build a bounded evidence page while preserving the original run failure count. */
export function buildRunFailureEvidencePage(
  inputs: readonly RunFailureEvidenceInput[],
  limit = 50,
): { evidence: RunFailureEvidence[]; shown: number; total: number; truncated: boolean } {
  const requestedLimit = Number.isFinite(limit) ? Math.floor(limit) : 50;
  const safeLimit = Math.max(1, Math.min(50, requestedLimit));
  const evidence: RunFailureEvidence[] = [];
  let serializedChars = 0;
  for (const input of inputs.slice(0, safeLimit)) {
    const entry = buildRunFailureEvidence(input);
    const entrySize = JSON.stringify(entry).length;
    if (serializedChars + entrySize > MAX_EVIDENCE_PAGE_CHARS) break;
    evidence.push(entry);
    serializedChars += entrySize;
  }
  return { evidence, shown: evidence.length, total: inputs.length, truncated: inputs.length > evidence.length };
}
