/**
 * HAR inventory adapter.
 *
 * Turns captured network traffic into inventory endpoints without requiring
 * source access. Sensitive request headers are omitted from endpoint metadata;
 * the raw capture file remains the source of truth.
 */

import * as fs from 'fs';
import { parseHar } from '../parsers/har-parser';
import type { ParsedHarRequest } from '../parsers/har-parser';
import { generateId } from '../../utils/helpers';
import type {
  ApiSourceRef,
  DiscoveredApi,
  DiscoveredApiBody,
  DiscoveredApiParameter,
} from '../api-discovery/types';
import { normalizeInventoryPath } from './helpers';
import type {
  ApiInventoryAdapter,
  ApiInventoryInput,
  ApiInventoryResult,
} from './types';

const SENSITIVE_HEADERS = new Set([
  'authorization',
  'cookie',
  'proxy-authorization',
  'set-cookie',
  'x-api-key',
  'x-auth-token',
]);

function toBody(request: ParsedHarRequest): DiscoveredApiBody | undefined {
  const body = request.body;
  if (!body || body.type === 'none') return undefined;

  if (body.type === 'raw') {
    const format = body.format ?? 'text';
    let example: unknown = body.content;
    if (format === 'json' && typeof body.content === 'string') {
      try {
        example = JSON.parse(body.content);
      } catch {
        example = body.content;
      }
    }
    return {
      type: format === 'json' ? 'json' : 'text',
      example,
    };
  }

  if (body.type === 'x-www-form-urlencoded' || body.type === 'form-data') {
    return {
      type: 'form',
      example: body.content,
    };
  }

  if (body.type === 'graphql') {
    return {
      type: 'graphql',
      example: body.content,
    };
  }

  return { type: String(body.type) };
}

function toParams(request: ParsedHarRequest): DiscoveredApiParameter[] {
  const params: DiscoveredApiParameter[] = [];
  for (const query of request.query ?? []) {
    if (!query.key) continue;
    params.push({
      name: query.key,
      location: 'query',
      type: 'string',
      example: query.value,
    });
  }
  for (const header of request.headers ?? []) {
    const name = header.key.toLowerCase();
    if (SENSITIVE_HEADERS.has(name)) continue;
    params.push({
      name: header.key,
      location: 'header',
      type: 'string',
      example: header.value,
    });
  }
  return params;
}

function toEndpoint(request: ParsedHarRequest, filePath: string, sourceRef: ApiSourceRef): DiscoveredApi {
  const path = normalizeInventoryPath(request.url);
  return {
    id: generateId(`har-${request.method}-${request.url}`),
    framework: 'unknown',
    method: request.method.toUpperCase(),
    pathExpression: path,
    resolvedPath: path,
    confidence: 'medium',
    sourceKind: 'har',
    sourceRef,
    sourceRefs: [sourceRef],
    source: {
      filePath,
      line: 0,
      symbolName: request.name,
    },
    params: toParams(request),
    requestBody: toBody(request),
    responses: request.responseStatus
      ? [{ statusCode: request.responseStatus }]
      : undefined,
    tags: ['har'],
  };
}

export class HarInventoryAdapter implements ApiInventoryAdapter {
  readonly id = 'har';
  readonly kind = 'har' as const;

  supports(input: ApiInventoryInput): boolean {
    return input.kind === 'har';
  }

  async load(input: ApiInventoryInput): Promise<ApiInventoryResult> {
    if (input.kind !== 'har') {
      throw new Error('HarInventoryAdapter received a non-HAR input');
    }
    const raw = await fs.promises.readFile(input.filePath, 'utf-8');
    const { requests } = parseHar(raw, { collectionName: input.collectionName });
    const sourceRef: ApiSourceRef = {
      kind: 'har',
      uri: input.filePath,
      label: input.collectionName,
    };
    return {
      endpoints: requests.map((request) => toEndpoint(request, input.filePath, sourceRef)),
      warnings: [],
      metadata: {
        sourceKind: 'har',
        sourceRef,
      },
    };
  }
}
