/**
 * Manual inventory adapter.
 *
 * Accepts explicitly declared endpoints. Provenance is user assertion, so the
 * default confidence stays whatever the caller supplied (or 'high').
 */

import type { ApiSourceRef } from '../api-discovery/types';
import { withSourceRef } from './helpers';
import type {
  ApiInventoryAdapter,
  ApiInventoryInput,
  ApiInventoryResult,
} from './types';

export class ManualInventoryAdapter implements ApiInventoryAdapter {
  readonly id = 'manual';
  readonly kind = 'manual' as const;

  supports(input: ApiInventoryInput): boolean {
    return input.kind === 'manual';
  }

  async load(input: ApiInventoryInput): Promise<ApiInventoryResult> {
    if (input.kind !== 'manual') {
      throw new Error('ManualInventoryAdapter received a non-manual input');
    }
    const sourceRef: ApiSourceRef = input.sourceRef ?? {
      kind: 'manual',
      uri: 'manual',
      label: 'Manual annotations',
    };
    return {
      endpoints: input.endpoints.map((endpoint) => withSourceRef(endpoint, sourceRef)),
      warnings: [],
      metadata: {
        sourceKind: 'manual',
        sourceRef,
      },
    };
  }
}
