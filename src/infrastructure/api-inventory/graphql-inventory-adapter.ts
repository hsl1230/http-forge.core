/**
 * GraphQL inventory adapter.
 *
 * Treats each named operation in a GraphQL document as an endpoint on the
 * GraphQL transport (`POST <endpoint>`), reusing the existing operation
 * extractor from `GraphQLSchemaService`. No schema fetch is required: an
 * operation inventory is useful even when the endpoint is offline.
 */

import { generateId } from '../../utils/helpers';
import type { IGraphQLSchemaService } from '../graphql/graphql-schema-service';
import type { ApiSourceRef, DiscoveredApi } from '../api-discovery/types';
import { normalizeInventoryPath } from './helpers';
import type {
  ApiInventoryAdapter,
  ApiInventoryInput,
  ApiInventoryResult,
} from './types';

type OperationExtractor = Pick<IGraphQLSchemaService, 'extractOperations'>;

export class GraphQLInventoryAdapter implements ApiInventoryAdapter {
  readonly id = 'graphql';
  readonly kind = 'graphql' as const;

  constructor(private readonly schemaService: OperationExtractor) {}

  supports(input: ApiInventoryInput): boolean {
    return input.kind === 'graphql';
  }

  async load(input: ApiInventoryInput): Promise<ApiInventoryResult> {
    if (input.kind !== 'graphql') {
      throw new Error('GraphQLInventoryAdapter received a non-GraphQL input');
    }

    const endpointUrl = input.endpointUrl ?? '/graphql';
    const path = normalizeInventoryPath(endpointUrl);
    const sourceRef: ApiSourceRef = input.sourceRef ?? {
      kind: 'graphql',
      uri: endpointUrl,
      label: 'GraphQL operations',
    };

    let operations = this.schemaService.extractOperations(input.document);
    if (input.operationName) {
      operations = operations.filter((operation) => operation.name === input.operationName);
    }

    const warnings = operations.length === 0
      ? [{
          code: 'graphql-no-operations',
          message: input.operationName
            ? `No GraphQL operation named "${input.operationName}" was found`
            : 'No GraphQL operations were found in the document',
        }]
      : [];

    const endpoints: DiscoveredApi[] = operations.map((operation) => ({
      id: generateId(`graphql-${operation.type}-${operation.name}`),
      framework: 'unknown',
      method: 'POST',
      pathExpression: path,
      resolvedPath: path,
      confidence: 'high',
      sourceKind: 'graphql',
      sourceRef,
      sourceRefs: [sourceRef],
      source: {
        filePath: sourceRef.uri,
        line: operation.line,
        symbolName: operation.name,
      },
      description: `${operation.type} ${operation.name}`,
      requestBody: {
        type: 'graphql',
        example: {
          query: input.document,
          operationName: operation.name === '(anonymous)' ? undefined : operation.name,
        },
      },
      tags: ['graphql', `operation:${operation.name}`, `type:${operation.type}`],
    }));

    return {
      endpoints,
      warnings,
      metadata: {
        sourceKind: 'graphql',
        sourceRef,
      },
    };
  }
}
