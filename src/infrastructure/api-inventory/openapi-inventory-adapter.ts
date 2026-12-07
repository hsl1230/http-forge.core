/**
 * OpenAPI inventory adapter.
 *
 * Reuses `IOpenApiImporter` (which produces a standard collection) and then the
 * collection adapter's conversion. The importer persists the collection by
 * design, so an imported source remains usable by the normal collection tools.
 */

import type { IOpenApiImporter } from '../openapi/interfaces';
import { inventoryResultFromCollection } from './collection-inventory-adapter';
import type {
  ApiInventoryAdapter,
  ApiInventoryInput,
  ApiInventoryResult,
} from './types';

export class OpenApiInventoryAdapter implements ApiInventoryAdapter {
  readonly id = 'openapi';
  readonly kind = 'openapi' as const;

  constructor(private readonly importer: IOpenApiImporter) {}

  supports(input: ApiInventoryInput): boolean {
    return input.kind === 'openapi';
  }

  async load(input: ApiInventoryInput): Promise<ApiInventoryResult> {
    if (input.kind !== 'openapi') {
      throw new Error('OpenApiInventoryAdapter received a non-OpenAPI input');
    }
    if (!input.filePath && !input.url) {
      throw new Error('OpenAPI inventory input requires filePath or url');
    }

    const imported = input.url
      ? await this.importer.importFromUrl(input.url, { collectionName: input.collectionName })
      : await this.importer.import(input.filePath!, { collectionName: input.collectionName });

    const sourceRef = {
      kind: 'openapi' as const,
      uri: input.url ?? input.filePath!,
      version: imported.collection.version,
    };
    return inventoryResultFromCollection(imported.collection, sourceRef);
  }
}
