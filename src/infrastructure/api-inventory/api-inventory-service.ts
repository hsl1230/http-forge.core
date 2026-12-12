/**
 * API Inventory — source-agnostic merge service.
 *
 * Adapters load endpoints from one source each. This service merges them,
 * deduplicates by method + normalized path, preserves provenance, and returns a
 * deterministic inventory that downstream workflow/test/docs features consume.
 */

import type {
  ApiSourceRef,
  DiscoveredApi,
  DiscoveryWarning,
} from '../api-discovery/types';
import {
  compareInventoryEndpoints,
  confidenceRank,
  inventoryEndpointKey,
  mergeSourceRefs,
  normalizeInventoryPath,
  sourceKey,
  withSourceRef,
} from './helpers';
import type {
  ApiInventory,
  ApiInventoryAdapter,
  ApiInventoryBuildInput,
  ApiInventoryFreshness,
  ApiInventoryInput,
  ApiInventoryResult,
  ApiInventoryServiceOptions,
  IApiInventoryService,
} from './types';

function normalizeEndpoint(endpoint: DiscoveredApi): DiscoveredApi {
  const path = normalizeInventoryPath(endpoint.resolvedPath ?? endpoint.pathExpression);
  return {
    ...endpoint,
    pathExpression: path,
    resolvedPath: path,
  };
}

function mergeEndpoints(existing: DiscoveredApi, incoming: DiscoveredApi): DiscoveredApi {
  const winner = confidenceRank(incoming.confidence) > confidenceRank(existing.confidence)
    ? incoming
    : existing;
  const loser = winner === incoming ? existing : incoming;

  const refs = mergeSourceRefs(
    [...(existing.sourceRefs ?? []), ...(existing.sourceRef ? [existing.sourceRef] : [])],
    [...(incoming.sourceRefs ?? []), ...(incoming.sourceRef ? [incoming.sourceRef] : [])],
  );

  return {
    ...loser,
    ...winner,
    pathExpression: normalizeInventoryPath(winner.resolvedPath ?? winner.pathExpression),
    resolvedPath: normalizeInventoryPath(winner.resolvedPath ?? winner.pathExpression),
    sourceKind: winner.sourceKind ?? loser.sourceKind,
    sourceRef: winner.sourceRef ?? loser.sourceRef,
    sourceRefs: refs,
    tags: [...new Set([...(existing.tags ?? []), ...(incoming.tags ?? [])])],
  };
}

function mergeResults(results: readonly ApiInventoryResult[]): DiscoveredApi[] {
  const byKey = new Map<string, DiscoveredApi>();

  for (const result of results) {
    for (const rawEndpoint of result.endpoints) {
      const endpoint = withSourceRef(normalizeEndpoint(rawEndpoint), result.metadata.sourceRef);
      const key = inventoryEndpointKey(endpoint);
      const existing = byKey.get(key);
      byKey.set(key, existing ? mergeEndpoints(existing, endpoint) : endpoint);
    }
  }

  return [...byKey.values()].sort(compareInventoryEndpoints);
}

export class ApiInventoryService implements IApiInventoryService {
  private readonly adapters: ApiInventoryAdapter[];
  private inventory?: ApiInventory;

  constructor(options: ApiInventoryServiceOptions = {}) {
    this.adapters = [...(options.adapters ?? [])];
  }

  addAdapter(adapter: ApiInventoryAdapter): void {
    this.adapters.push(adapter);
  }

  async build(input: ApiInventoryBuildInput): Promise<ApiInventory> {
    const inputs: ApiInventoryInput[] = 'sources' in input ? input.sources : [input];
    const results: ApiInventoryResult[] = [];
    const warnings: DiscoveryWarning[] = [];
    const sources = new Map<string, ApiSourceRef>();
    const freshness: Record<string, ApiInventoryFreshness> = {};

    for (const sourceInput of inputs) {
      const adapter = this.adapters.find((candidate) => candidate.supports(sourceInput));
      if (!adapter) {
        warnings.push({
          code: 'inventory-adapter-not-found',
          message: `No inventory adapter supports source kind "${sourceInput.kind}"`,
        });
        continue;
      }

      try {
        const result = await adapter.load(sourceInput);
        results.push(result);
        sources.set(sourceKey(result.metadata.sourceRef), result.metadata.sourceRef);
        warnings.push(...result.warnings);

        if (adapter.freshness) {
          try {
            freshness[sourceKey(result.metadata.sourceRef)] = await adapter.freshness(sourceInput);
          } catch {
            freshness[sourceKey(result.metadata.sourceRef)] = { status: 'unknown' };
          }
        }
      } catch (error) {
        warnings.push({
          code: 'inventory-adapter-failed',
          message: `Inventory adapter "${adapter.id}" failed: ${error instanceof Error ? error.message : String(error)}`,
        });
      }
    }

    this.inventory = {
      sources: [...sources.values()],
      endpoints: mergeResults(results),
      warnings,
      ...(Object.keys(freshness).length > 0 ? { freshness } : {}),
    };
    return this.inventory;
  }

  getInventory(): ApiInventory | undefined {
    return this.inventory;
  }

  invalidate(): void {
    this.inventory = undefined;
  }
}
