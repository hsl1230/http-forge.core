/**
 * MCP tool profiles (B-07): deterministic tool-list presets.
 *
 * `full` leaves the current tool list untouched. `read-only` is derived from
 * explicit tool annotations so it can never expose a tool that is not marked
 * readOnlyHint. The other profiles use explicit suffix allowlists.
 */

import type { McpToolProfile } from '../infrastructure/config';

type ToolLike = {
  name: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
};

const READ_SUFFIXES = [
  'list_collections', 'list_folders', 'list_requests', 'search_requests', 'get_request',
  'get_request_script', 'list_suites', 'get_suite', 'get_suite_node', 'list_suite_node_paths',
  'list_environments', 'get_environment_variables', 'get_globals', 'list_skills', 'get_skill',
  'list_documentation', 'get_documentation', 'analyze_coverage', 'ai_analyze_coverage',
  'suggest_assertions', 'suggest_env_vars', 'ai_suggest_env_vars', 'suggest_structural_improvements',
  'suggest_workflow', 'heal_assertions', 'explain_failure', 'validate_against_spec',
  'check_drift', 'suggest_workflow', 'get_requests_for_enhancement', 'generate_iteration_data',
];

const EXECUTION_SUFFIXES = [
  ...READ_SUFFIXES,
  'run_request', 'run_folder', 'run_collection', 'run_suite',
  'get_run_status', 'get_run_summary', 'get_failed_requests', 'get_request_result',
  'compare_runs', 'diagnose_run', 'cancel_run', 'get_run_baseline', 'list_run_history',
  'list_proposals', 'get_proposal', 'reject_proposal',
];

const DIAGNOSE_SUFFIXES = [
  'list_collections', 'list_folders', 'list_requests', 'search_requests', 'get_request',
  'get_request_script', 'list_suites', 'get_suite', 'get_suite_node', 'list_suite_node_paths',
  'list_proposals', 'get_proposal', 'reject_proposal',
  'run_request', 'run_folder', 'run_collection', 'run_suite',
  'get_run_status', 'get_run_summary', 'get_failed_requests', 'get_request_result',
  'compare_runs', 'diagnose_run', 'cancel_run', 'get_run_baseline', 'list_run_history',
  'list_proposals', 'get_proposal', 'reject_proposal', 'explain_failure', 'heal_assertions',
  'apply_assertion_repair', 'generate_iteration_data',
];

const MAINTAIN_SUFFIXES = [
  ...new Set([
    ...DIAGNOSE_SUFFIXES,
    'create_collection', 'rename_collection', 'delete_collection', 'duplicate_collection',
    'create_folder', 'delete_folder', 'create_request', 'update_request', 'delete_request',
    'set_request_script', 'reorder_collection_items',
    'create_suite', 'update_suite_config', 'add_suite_node', 'update_suite_node',
    'remove_suite_node', 'move_suite_node', 'add_suite_requests', 'remove_suite_request',
    'reorder_suite_requests', 'duplicate_suite', 'delete_suite',
    'select_environment', 'create_environment', 'delete_environment',
    'set_environment_variable', 'unset_environment_variable', 'set_global_variable',
    'create_request_from_endpoint', 'generate_test_suite', 'generate_workflow', 'qa_api',
    'propose_update', 'check_drift', 'apply_env_vars', 'apply_request_enhancements',
    'apply_structural_improvements', 'design_api_from_intent', 'review_suite',
    'scaffold_collection_from_openapi', 'generate_request_from_intent', 'generate_scenarios',
  ]),
];

const AUTHOR_SUFFIXES = [
  'list_collections', 'list_folders', 'list_requests', 'search_requests', 'get_request',
  'get_request_script', 'list_suites', 'get_suite', 'get_suite_node', 'list_suite_node_paths',
  'list_environments', 'get_environment_variables', 'get_globals', 'list_skills', 'get_skill',
  'list_documentation', 'get_documentation', 'analyze_coverage', 'ai_analyze_coverage',
  'suggest_assertions', 'suggest_env_vars', 'ai_suggest_env_vars', 'suggest_structural_improvements',
  'suggest_workflow', 'heal_assertions', 'validate_against_spec', 'check_drift',
  'create_collection', 'rename_collection', 'delete_collection', 'duplicate_collection',
  'create_folder', 'delete_folder', 'create_request', 'update_request', 'delete_request',
  'set_request_script', 'reorder_collection_items',
  'create_suite', 'update_suite_config', 'add_suite_node', 'update_suite_node',
  'remove_suite_node', 'move_suite_node', 'add_suite_requests', 'remove_suite_request',
  'reorder_suite_requests', 'duplicate_suite', 'delete_suite',
  'select_environment', 'create_environment', 'delete_environment',
  'set_environment_variable', 'unset_environment_variable', 'set_global_variable',
  'create_request_from_endpoint', 'generate_test_suite', 'generate_workflow',
  'apply_env_vars', 'apply_request_enhancements', 'apply_structural_improvements',
  'design_api_from_intent', 'scaffold_collection_from_openapi', 'generate_request_from_intent',
  'generate_scenarios', 'review_suite', 'generate_iteration_data',
];

const PROFILE_SUFFIXES: Record<Exclude<McpToolProfile, 'full' | 'read-only'>, readonly string[]> = {
  execution: EXECUTION_SUFFIXES,
  diagnose: DIAGNOSE_SUFFIXES,
  maintain: MAINTAIN_SUFFIXES,
  author: AUTHOR_SUFFIXES,
};

function matchesSuffix(name: string, suffixes: readonly string[]): boolean {
  return suffixes.some((suffix) => name === suffix || name.endsWith(`_${suffix}`));
}

/** Filter a tool list according to the selected profile. Deterministic and stable-order preserving. */
export function applyToolProfile<T extends ToolLike>(tools: T[], profile: McpToolProfile | undefined): T[] {
  if (!profile || profile === 'full') return tools;
  if (profile === 'read-only') {
    return tools.filter((tool) => tool.annotations?.readOnlyHint === true);
  }
  const suffixes = PROFILE_SUFFIXES[profile];
  return tools.filter((tool) => matchesSuffix(tool.name, suffixes));
}
