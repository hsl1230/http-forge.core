/**
 * Collection inventory adapter.
 *
 * Bridges an already-loaded HTTP Forge collection (Postman/OpenAPI/HAR/curl
 * imports all end up here) into the discovery `DiscoveredApi` model, then adds
 * inventory provenance.
 */

import { collectionToEndpoints } from '../architect/collection-to-endpoints';
import type { Collection } from '../../types/collection';
import type { ApiSourceRef, DiscoveredApi } from '../api-discovery/types';
import { normalizeInventoryPath, withSourceRef } from './helpers';
import type {
  ApiInventoryAdapter,
  ApiInventoryInput,
  ApiInventoryResult,
} from './types';

function normalizeEndpoint(endpoint: DiscoveredApi, sourceRef: ApiSourceRef): DiscoveredApi {
  const path = normalizeInventoryPath(endpoint.resolvedPath ?? endpoint.pathExpression);
  return withSourceRef({ ...endpoint, pathExpression: path, resolvedPath: path }, sourceRef);
}

/** Shared collection → inventory result conversion. */
export function inventoryResultFromCollection(
  collection: Collection,
  sourceRef: ApiSourceRef,
): ApiInventoryResult {
  return {
    endpoints: collectionToEndpoints(collection).map((endpoint) => normalizeEndpoint(endpoint, sourceRef)),
    warnings: [],
    metadata: {
      sourceKind: sourceRef.kind,
      sourceRef,
      version: collection.version,
    },
  };
}

export class CollectionInventoryAdapter implements ApiInventoryAdapter {
  readonly id = 'collection';
  readonly kind = 'manual' as const;

  supports(input: ApiInventoryInput): boolean {
    return input.kind === 'collection';
  }

  async load(input: ApiInventoryInput): Promise<ApiInventoryResult> {
    if (input.kind !== 'collection') {
      throw new Error('CollectionInventoryAdapter received a non-collection input');
    }
    const sourceRef = input.sourceRef ?? {
      kind: 'manual' as const,
      uri: input.collection.id,
      label: input.collection.name,
    };
    return inventoryResultFromCollection(input.collection, sourceRef);
  }
}
