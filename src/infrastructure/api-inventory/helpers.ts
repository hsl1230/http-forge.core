/**
 * Pure helpers for inventory normalization, ordering, and provenance merging.
 */

import type {
  ApiSourceRef,
  DiscoveredApi,
  EndpointConfidence,
} from '../api-discovery/types';

const METHOD_ORDER: Record<string, number> = {
  GET: 0,
  POST: 1,
  PUT: 2,
  PATCH: 3,
  DELETE: 4,
  HEAD: 5,
  OPTIONS: 6,
};

const CONFIDENCE_ORDER: Record<EndpointConfidence, number> = {
  low: 1,
  medium: 2,
  high: 3,
};

/**
 * Normalize a request URL/path into the inventory identity path.
 *
 * - strips a leading `{{variable}}` base URL placeholder
 * - strips a full URL origin (HAR captures use absolute URLs)
 * - drops query strings and fragments (they are not part of endpoint identity)
 * - converts `:param` to `{param}` for workflow/test-generator compatibility
 * - guarantees a leading slash and no trailing slash (except root)
 */
export function normalizeInventoryPath(raw: string): string {
  let path = (raw ?? '').trim();
  path = path.replace(/^\{\{[^}]+\}\}/, '');

  if (/^https?:\/\//i.test(path)) {
    try {
      // URL normalizes path braces to %7B/%7D; restore the discovery form.
      path = (new URL(path).pathname || '/')
        .replace(/%7B/gi, '{')
        .replace(/%7D/gi, '}');
    } catch {
      // Keep the raw value; it is still better than dropping the endpoint.
    }
  }

  path = path.replace(/[?#].*$/, '');
  if (!path.startsWith('/')) path = `/${path}`;
  path = path.replace(/:([A-Za-z_]\w*)/g, '{$1}');
  path = path.replace(/\/+$/, '');
  return path || '/';
}

/**
 * Stable identity key for deduplication.
 *
 * GraphQL operations share the same POST transport path, so the operation tag
 * is part of their identity. HTTP endpoints keep the method + path key.
 */
export function inventoryEndpointKey(endpoint: DiscoveredApi): string {
  const path = normalizeInventoryPath(endpoint.resolvedPath ?? endpoint.pathExpression);
  const operation = endpoint.sourceKind === 'graphql'
    ? endpoint.tags?.find((tag) => tag.startsWith('operation:'))
    : undefined;
  return `${endpoint.method.toUpperCase()} ${path}${operation ? ` ${operation}` : ''}`;
}

export function confidenceRank(confidence: EndpointConfidence): number {
  return CONFIDENCE_ORDER[confidence] ?? 0;
}

export function sourceKey(ref: ApiSourceRef): string {
  return `${ref.kind}:${ref.uri}`;
}

/** Union source refs by kind + uri, preserving order. */
export function mergeSourceRefs(
  first: readonly ApiSourceRef[] | undefined,
  second: readonly ApiSourceRef[] | undefined,
): ApiSourceRef[] {
  const merged: ApiSourceRef[] = [];
  const seen = new Set<string>();
  for (const ref of [...(first ?? []), ...(second ?? [])]) {
    const key = sourceKey(ref);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(ref);
  }
  return merged;
}

/** Attach inventory provenance without overwriting a richer existing ref. */
export function withSourceRef(endpoint: DiscoveredApi, sourceRef: ApiSourceRef): DiscoveredApi {
  const refs = mergeSourceRefs(endpoint.sourceRefs, [
    ...(endpoint.sourceRef ? [endpoint.sourceRef] : []),
    sourceRef,
  ]);
  return {
    ...endpoint,
    sourceKind: endpoint.sourceKind ?? sourceRef.kind,
    sourceRef: endpoint.sourceRef ?? sourceRef,
    sourceRefs: refs,
  };
}

/** Deterministic ordering: method, path, source file, line. */
export function compareInventoryEndpoints(a: DiscoveredApi, b: DiscoveredApi): number {
  const methodOrder =
    (METHOD_ORDER[a.method.toUpperCase()] ?? 99) -
    (METHOD_ORDER[b.method.toUpperCase()] ?? 99);
  if (methodOrder !== 0) return methodOrder;

  const pathA = normalizeInventoryPath(a.resolvedPath ?? a.pathExpression);
  const pathB = normalizeInventoryPath(b.resolvedPath ?? b.pathExpression);
  if (pathA !== pathB) return pathA < pathB ? -1 : 1;

  const operationA = a.tags?.find((tag) => tag.startsWith('operation:')) ?? '';
  const operationB = b.tags?.find((tag) => tag.startsWith('operation:')) ?? '';
  if (operationA !== operationB) return operationA < operationB ? -1 : 1;

  if (a.source.filePath !== b.source.filePath) {
    return a.source.filePath < b.source.filePath ? -1 : 1;
  }
  return a.source.line - b.source.line;
}
