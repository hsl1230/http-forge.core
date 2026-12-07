/**
 * API Inventory — contracts for source-agnostic endpoint inventory.
 *
 * The inventory is the seam between raw sources (source code, OpenAPI, HAR,
 * cURL, Postman, manual annotations) and downstream capabilities (workflow
 * discovery, suite generation, drift, docs). It deliberately reuses the
 * discovery `DiscoveredApi` model so existing generators do not need a second
 * endpoint shape.
 */

import type { Collection } from '../../types/collection';
import type {
  ApiSourceKind,
  ApiSourceRef,
  DiscoveredApi,
  DiscoveryWarning,
} from '../api-discovery/types';

export type ApiInventoryInput =
  | {
      kind: 'source-code';
      workspaceFolder: string;
      includeProjectRoots?: string[];
    }
  | {
      kind: 'collection';
      collection: Collection;
      /** Defaults to a manual collection source. */
      sourceRef?: ApiSourceRef;
    }
  | {
      kind: 'openapi';
      filePath?: string;
      url?: string;
      collectionName?: string;
    }
  | {
      kind: 'har';
      filePath: string;
      collectionName?: string;
    }
  | {
      kind: 'curl';
      command: string;
      collectionName?: string;
    }
  | {
      kind: 'graphql';
      /** GraphQL document containing one or more operations. */
      document: string;
      /** Endpoint URL; defaults to `/graphql`. */
      endpointUrl?: string;
      /** Keep only this operation name. */
      operationName?: string;
      sourceRef?: ApiSourceRef;
    }
  | {
      kind: 'manual';
      endpoints: DiscoveredApi[];
      sourceRef?: ApiSourceRef;
    };

export type ApiInventoryBuildInput =
  | { sources: ApiInventoryInput[] }
  | ApiInventoryInput;

export interface ApiInventoryFreshness {
  status: 'fresh' | 'stale' | 'unknown';
  checkedAt?: string;
  gitHash?: string;
  maxMtime?: number;
}

export interface ApiInventoryResult {
  endpoints: DiscoveredApi[];
  warnings: DiscoveryWarning[];
  metadata: {
    sourceKind: ApiSourceKind;
    sourceRef: ApiSourceRef;
    generatedAt?: string;
    version?: string;
  };
}

export interface ApiInventory {
  sources: ApiSourceRef[];
  endpoints: DiscoveredApi[];
  warnings: DiscoveryWarning[];
  /** Freshness metadata only; never embedded in endpoint records. */
  freshness?: Record<string, ApiInventoryFreshness>;
}

export interface ApiInventoryAdapter {
  readonly id: string;
  readonly kind: ApiSourceKind;

  /** Cheap check before loading. */
  supports(input: ApiInventoryInput): boolean;

  /** Deterministic: sort by method, path, source. */
  load(input: ApiInventoryInput): Promise<ApiInventoryResult>;

  /** Optional freshness signal for drift and docs. */
  freshness?(input: ApiInventoryInput): Promise<ApiInventoryFreshness>;
}

export interface ApiInventoryServiceOptions {
  adapters?: ApiInventoryAdapter[];
}

export interface IApiInventoryService {
  addAdapter(adapter: ApiInventoryAdapter): void;
  build(input: ApiInventoryBuildInput): Promise<ApiInventory>;
  getInventory(): ApiInventory | undefined;
  invalidate(): void;
}
