/** Shared helpers for MCP tool schema builders. */
export function enumProp(description: string, values: readonly string[]): Record<string, unknown> {
  const base: Record<string, unknown> = { type: 'string', description };
  if (values.length > 0) base.enum = [...values];
  return base;
}

const DRY_RUN_PROP = {
  type: 'boolean',
  description:
    'Preview only: return the exact diff, target and previewHash without writing anything. ' +
    'Re-run the same call without dryRun (and optionally with the returned previewHash) to apply.',
};

const PREVIEW_HASH_PROP = {
  type: 'string',
  description:
    'Optional previewHash returned by a dryRun preview. When supplied, apply is rejected as stale ' +
    '(NEEDS_APPROVAL) if the target or proposed change changed since that preview.',
};

/**
 * Add uniform `dryRun` + `previewHash` inputs to the named mutating tools.
 * Tools that already declare `dryRun` (discovery/generation) are untouched.
 */
export function withMutationPreviewSchema<T extends { name: string; inputSchema: Record<string, unknown>; description?: string }>(
  tools: T[],
  previewableNames: readonly string[],
): T[] {
  const names = new Set(previewableNames);
  return tools.map((tool) => {
    const matched = [...names].some((suffix) => tool.name === suffix || tool.name.endsWith(`_${suffix}`));
    if (!matched) return tool;
    const inputSchema = tool.inputSchema as { properties?: Record<string, unknown> };
    if (!inputSchema.properties || 'dryRun' in inputSchema.properties) return tool;
    return {
      ...tool,
      description: `${tool.description ?? ''} Supports dryRun:true for a no-write diff preview bound by previewHash.`.trim(),
      inputSchema: {
        ...inputSchema,
        properties: {
          ...inputSchema.properties,
          dryRun: DRY_RUN_PROP,
          previewHash: PREVIEW_HASH_PROP,
        },
      },
    };
  });
}

/** Generic mutating tools that expose a dryRun diff preview (used as validation set). */
export const GENERIC_MUTATION_PREVIEW_TOOLS = [
  'rename_collection', 'delete_collection', 'delete_folder',
  'update_request', 'delete_request', 'set_request_script', 'reorder_collection_items',
  'update_suite_config', 'add_suite_node', 'update_suite_node', 'remove_suite_node',
  'move_suite_node', 'add_suite_requests', 'remove_suite_request',
  'reorder_suite_requests', 'duplicate_suite', 'delete_suite',
  'create_environment', 'delete_environment', 'set_environment_variable',
  'unset_environment_variable', 'set_global_variable',
] as const;


const DETAIL_PROP = {
  type: 'string',
  enum: ['summary', 'full'],
  description:
    'Optional result detail projection. "summary" omits heavy bodies/headers/result lists and marks the result truncated; default is the existing shape.',
};

/** Tools whose result supports the uniform `detail` projection. */
export const DETAIL_TOOL_SUFFIXES = [
  'list_requests', 'get_request', 'get_failed_requests', 'get_request_result',
  'run_request', 'run_folder', 'run_collection', 'run_suite',
  'diagnose_run', 'compare_runs', 'get_run_summary', 'get_run_status',
] as const;

/** Add the uniform `detail` input to read/run/result tools that do not already declare it. */
export function withDetailSchema<T extends { name: string; inputSchema: Record<string, unknown>; description?: string }>(
  tools: T[],
  detailNames: readonly string[] = DETAIL_TOOL_SUFFIXES,
): T[] {
  const names = new Set(detailNames);
  return tools.map((tool) => {
    const matched = [...names].some((suffix) => tool.name === suffix || tool.name.endsWith(`_${suffix}`));
    if (!matched) return tool;
    const inputSchema = tool.inputSchema as { properties?: Record<string, unknown> };
    if (!inputSchema.properties || 'detail' in inputSchema.properties) return tool;
    return {
      ...tool,
      inputSchema: {
        ...inputSchema,
        properties: { ...inputSchema.properties, detail: DETAIL_PROP },
      },
    };
  });
}
