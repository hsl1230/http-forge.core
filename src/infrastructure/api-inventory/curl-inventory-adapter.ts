/**
 * cURL inventory adapter.
 *
 * Parses an inline cURL command into a single inventory endpoint. cURL has no
 * source file, so the command itself is the provenance channel and the parsed
 * request name is used as the label.
 */

import { parseCurlCommand } from '../parsers/curl-parser';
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
  'x-api-key',
  'x-auth-token',
]);

function bodyFromCurl(content: string, format: 'json' | 'text'): DiscoveredApiBody {
  let example: unknown = content;
  if (format === 'json') {
    try {
      example = JSON.parse(content);
    } catch {
      example = content;
    }
  }
  return { type: format === 'json' ? 'json' : 'text', example };
}

function paramsFromCurl(
  queryParams: Array<{ key: string; value: string }>,
  headers: Array<{ key: string; value: string }>,
): DiscoveredApiParameter[] {
  const params: DiscoveredApiParameter[] = [];
  for (const query of queryParams) {
    params.push({
      name: query.key,
      location: 'query',
      type: 'string',
      example: query.value,
    });
  }
  for (const header of headers) {
    if (SENSITIVE_HEADERS.has(header.key.toLowerCase())) continue;
    params.push({
      name: header.key,
      location: 'header',
      type: 'string',
      example: header.value,
    });
  }
  return params;
}

export class CurlInventoryAdapter implements ApiInventoryAdapter {
  readonly id = 'curl';
  readonly kind = 'curl' as const;

  supports(input: ApiInventoryInput): boolean {
    return input.kind === 'curl';
  }

  async load(input: ApiInventoryInput): Promise<ApiInventoryResult> {
    if (input.kind !== 'curl') {
      throw new Error('CurlInventoryAdapter received a non-cURL input');
    }
    const parsed = parseCurlCommand(input.command);
    if (!parsed.url) {
      throw new Error('cURL command did not contain a URL');
    }

    const path = normalizeInventoryPath(parsed.url);
    const sourceRef: ApiSourceRef = {
      kind: 'curl',
      uri: 'inline-curl',
      label: input.collectionName ?? parsed.name,
    };
    const endpoint: DiscoveredApi = {
      id: generateId(`curl-${parsed.method}-${path}`),
      framework: 'unknown',
      method: parsed.method.toUpperCase(),
      pathExpression: path,
      resolvedPath: path,
      confidence: 'medium',
      sourceKind: 'curl',
      sourceRef,
      sourceRefs: [sourceRef],
      source: {
        filePath: 'inline-curl',
        line: 0,
        symbolName: parsed.name,
      },
      params: paramsFromCurl(parsed.queryParams, parsed.headers),
      requestBody: parsed.body ? bodyFromCurl(parsed.body.content, parsed.body.format) : undefined,
      tags: ['curl'],
    };

    return {
      endpoints: [endpoint],
      warnings: [],
      metadata: {
        sourceKind: 'curl',
        sourceRef,
      },
    };
  }
}
