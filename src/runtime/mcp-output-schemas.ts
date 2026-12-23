/**
 * Precise MCP output schemas (B-02) for the covered diagnosis/run/compare tools.
 *
 * These are intentionally a small, dependency-free JSON-Schema subset: the
 * hand-rolled MCP adapters only need structural validation, not a general
 * validator engine. The generic object schema remains the fallback for tools
 * without a precise schema.
 */

export type McpOutputSchema = {
  type?: string | string[];
  required?: string[];
  properties?: Record<string, McpOutputSchema>;
  additionalProperties?: boolean | McpOutputSchema;
  items?: McpOutputSchema;
  enum?: unknown[];
  [key: string]: unknown;
};

const ENVELOPE_REQUIRED = [
  'status',
  'summary',
  'data',
  'artifacts',
  'warnings',
  'truncated',
  'nextActions',
];

const ENVELOPE_PROPERTIES: Record<string, McpOutputSchema> = {
  status: { type: 'string', enum: ['success', 'running', 'error'] },
  summary: { type: 'string' },
  data: { type: 'object' },
  artifacts: { type: 'array' },
  warnings: { type: 'array', items: { type: 'string' } },
  truncated: { type: 'boolean' },
  nextActions: {
    type: 'array',
    items: {
      type: 'object',
      required: ['tool', 'args', 'why'],
      properties: {
        tool: { type: 'string' },
        args: { type: 'object' },
        why: { type: 'string' },
      },
      additionalProperties: true,
    },
  },
};

function envelopeSchema(extraProperties: Record<string, McpOutputSchema> = {}): McpOutputSchema {
  return {
    type: 'object',
    additionalProperties: true,
    required: ENVELOPE_REQUIRED,
    properties: { ...ENVELOPE_PROPERTIES, ...extraProperties },
  };
}

/** Schemas keyed by tool-name suffix. */
export const MCP_OUTPUT_SCHEMAS: Record<string, McpOutputSchema> = {
  diagnose_run: envelopeSchema(),
  compare_runs: envelopeSchema({
    data: {
      type: 'object',
      properties: {
        outcomes: { type: 'object' },
        page: { type: 'object' },
      },
      additionalProperties: true,
    },
  }),
  run_request: envelopeSchema({
    request: { type: 'string' },
    ok: { type: 'boolean' },
    allPassed: { type: 'boolean' },
  }),
  run_folder: {
    type: 'object',
    additionalProperties: true,
    required: ['environment', 'summary'],
    properties: {
      collection: { type: 'string' },
      environment: { type: 'string' },
      summary: {
        type: 'object',
        required: ['total', 'passed', 'failed', 'allPassed'],
        properties: {
          total: { type: 'number' },
          passed: { type: 'number' },
          failed: { type: 'number' },
          allPassed: { type: 'boolean' },
        },
        additionalProperties: true,
      },
    },
  },
  run_collection: {
    type: 'object',
    additionalProperties: true,
    required: ['environment', 'summary'],
    properties: {
      collection: { type: 'string' },
      environment: { type: 'string' },
      summary: {
        type: 'object',
        required: ['total', 'passed', 'failed', 'allPassed'],
        properties: {
          total: { type: 'number' },
          passed: { type: 'number' },
          failed: { type: 'number' },
          allPassed: { type: 'boolean' },
        },
        additionalProperties: true,
      },
    },
  },
  run_suite: {
    type: 'object',
    additionalProperties: true,
    required: ['environment', 'summary'],
    properties: {
      suite: { type: 'string' },
      environment: { type: 'string' },
      summary: {
        type: 'object',
        required: ['total', 'passed', 'failed', 'allPassed'],
        properties: {
          total: { type: 'number' },
          passed: { type: 'number' },
          failed: { type: 'number' },
          allPassed: { type: 'boolean' },
        },
        additionalProperties: true,
      },
    },
  },
  get_run_status: {
    type: 'object',
    additionalProperties: true,
    required: ['runId', 'status'],
    properties: { runId: { type: 'string' }, status: { type: 'string' } },
  },
  get_run_summary: {
    type: 'object',
    additionalProperties: true,
    required: ['runId', 'status'],
    properties: { runId: { type: 'string' }, status: { type: 'string' } },
  },
  get_failed_requests: {
    type: 'object',
    additionalProperties: true,
    required: ['runId', 'status', 'totalFailed'],
    properties: { runId: { type: 'string' }, status: { type: 'string' }, totalFailed: { type: 'number' } },
  },

  // ── Pure JSON / management tools ────────────────────────────────────────
  // Envelope-producing tools advertise the envelope (the modern
  // structuredContent shape); flat tools advertise their flat result object.
  list_collections: envelopeSchema({
    data: {
      type: 'object',
      required: ['collections'],
      properties: { collections: { type: 'array' } },
      additionalProperties: true,
    },
  }),
  get_request: envelopeSchema({
    data: {
      type: 'object',
      required: ['id', 'name', 'method', 'url'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        method: { type: 'string' },
        url: { type: 'string' },
      },
      additionalProperties: true,
    },
  }),
  get_proposal: envelopeSchema({
    data: {
      type: 'object',
      required: ['id', 'kind', 'state'],
      properties: {
        id: { type: 'string' },
        kind: { type: 'string' },
        state: { type: 'string' },
      },
      additionalProperties: true,
    },
  }),
  get_run_baseline: envelopeSchema(),
  list_run_history: envelopeSchema(),
  list_folders: {
    type: 'object',
    additionalProperties: true,
    required: ['collection', 'folders'],
    properties: {
      collection: { type: 'string' },
      folders: {
        type: 'array',
        items: {
          type: 'object',
          required: ['path', 'requestCount'],
          properties: {
            path: { type: 'string' },
            requestCount: { type: 'number' },
          },
          additionalProperties: true,
        },
      },
    },
  },
  list_requests: {
    type: 'object',
    additionalProperties: true,
    required: ['collection', 'total', 'offset', 'limit', 'requests'],
    properties: {
      collection: { type: 'string' },
      total: { type: 'number' },
      offset: { type: 'number' },
      limit: { type: 'number' },
      requests: { type: 'array' },
    },
  },
  search_requests: {
    type: 'object',
    additionalProperties: true,
    required: ['collection', 'query', 'total', 'requests'],
    properties: {
      collection: { type: 'string' },
      query: { type: 'string' },
      total: { type: 'number' },
      requests: { type: 'array' },
    },
  },
  get_environment: {
    type: 'object',
    additionalProperties: true,
    required: ['name', 'variables'],
    properties: {
      name: { type: 'string' },
      variables: { type: 'object' },
    },
  },
  list_environments: {
    type: 'object',
    additionalProperties: true,
    required: ['environments', 'active'],
    properties: {
      environments: { type: 'array' },
      active: { type: 'string' },
    },
  },
  get_environment_variables: {
    type: 'object',
    additionalProperties: true,
    required: ['environment', 'active', 'fileVariables', 'sessionOverrides', 'resolved'],
    properties: {
      environment: { type: 'string' },
      active: { type: 'boolean' },
      fileVariables: { type: 'object' },
      sessionOverrides: { type: 'object' },
      resolved: { type: 'object' },
    },
  },
  set_variable: {
    type: 'object',
    additionalProperties: true,
    required: ['set', 'key', 'environment'],
    properties: {
      set: { type: 'boolean' },
      key: { type: 'string' },
      environment: { type: 'string' },
    },
  },
  get_globals: {
    type: 'object',
    additionalProperties: true,
    required: ['globals'],
    properties: { globals: { type: 'object' } },
  },
  list_suites: {
    type: 'object',
    additionalProperties: true,
    required: ['suites'],
    properties: { suites: { type: 'array' } },
  },
  get_suite: {
    type: 'object',
    additionalProperties: true,
    required: ['id', 'name', 'nodes', 'requests'],
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      nodes: { type: 'array' },
      requests: { type: 'array' },
    },
  },
  get_request_script: {
    type: 'object',
    additionalProperties: true,
    required: ['collection', 'request', 'phase', 'script'],
    properties: {
      collection: { type: 'string' },
      request: { type: 'string' },
      phase: { type: 'string' },
      script: { type: 'string' },
    },
  },
  list_proposals: {
    type: 'object',
    additionalProperties: true,
    required: ['proposals'],
    properties: { proposals: { type: 'array' } },
  },
};

/** Return the precise schema for a tool name, or undefined when none exists. */
export function getMcpOutputSchema(toolName: string): McpOutputSchema | undefined {
  for (const [suffix, schema] of Object.entries(MCP_OUTPUT_SCHEMAS)) {
    if (toolName === suffix || toolName.endsWith(`_${suffix}`)) return schema;
  }
  return undefined;
}

/** Minimal structural validator for the schema subset used above. */
export function validateMcpOutput(schema: McpOutputSchema, value: unknown, path = '$'): string[] {
  const errors: string[] = [];
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
    if (!types.includes(actual)) {
      errors.push(`${path}: expected ${types.join('|')}, got ${actual}`);
      return errors;
    }
  }
  if (schema.enum && !schema.enum.includes(value)) {
    errors.push(`${path}: expected one of ${schema.enum.map(String).join(', ')}`);
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in record)) errors.push(`${path}.${key}: required`);
    }
    for (const [key, childSchema] of Object.entries(schema.properties ?? {})) {
      if (key in record) errors.push(...validateMcpOutput(childSchema, record[key], `${path}.${key}`));
    }
  }
  if (Array.isArray(value) && schema.items) {
    value.forEach((item, index) => errors.push(...validateMcpOutput(schema.items!, item, `${path}[${index}]`)));
  }
  return errors;
}
