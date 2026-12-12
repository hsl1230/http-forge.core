/**
 * Source-code inventory adapter.
 *
 * Wraps the existing `ApiDiscoveryService` so source-code discovery participates
 * in the same inventory pipeline as external sources.
 */

import type { IApiDiscoveryService } from '../api-discovery/api-discovery-service';
import { computeProjectFreshness } from '../api-discovery/drift-engine';
import type { ApiSourceRef } from '../api-discovery/types';
import { withSourceRef } from './helpers';
import type {
  ApiInventoryAdapter,
  ApiInventoryFreshness,
  ApiInventoryInput,
  ApiInventoryResult,
} from './types';

export class SourceCodeInventoryAdapter implements ApiInventoryAdapter {
  readonly id = 'source-code';
  readonly kind = 'source-code' as const;

  constructor(private readonly discoveryService: IApiDiscoveryService) {}

  supports(input: ApiInventoryInput): boolean {
    return input.kind === 'source-code';
  }

  async load(input: ApiInventoryInput): Promise<ApiInventoryResult> {
    if (input.kind !== 'source-code') {
      throw new Error('SourceCodeInventoryAdapter received a non-source-code input');
    }

    const sourceRef: ApiSourceRef = {
      kind: 'source-code',
      uri: input.workspaceFolder,
    };
    const result = await this.discoveryService.discover({
      workspaceFolder: input.workspaceFolder,
      includeProjectRoots: input.includeProjectRoots,
    });

    return {
      endpoints: result.endpoints.map((endpoint) => withSourceRef(endpoint, sourceRef)),
      warnings: result.warnings,
      metadata: {
        sourceKind: 'source-code',
        sourceRef,
      },
    };
  }

  async freshness(input: ApiInventoryInput): Promise<ApiInventoryFreshness> {
    if (input.kind !== 'source-code') {
      return { status: 'unknown' };
    }
    const freshness = computeProjectFreshness(input.workspaceFolder);
    return {
      status: 'fresh',
      checkedAt: new Date().toISOString(),
      gitHash: freshness.gitHash,
      maxMtime: freshness.maxSourceMtime,
    };
  }
}
