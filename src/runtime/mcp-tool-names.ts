/**
 * MCP tool name constants.
 *
 * Kept separate from tool schemas so new tools are added here without
 * growing the schema module (Open/Closed).
 */

export const GENERIC_TOOL_NAMES = {
  listCollections: 'list_collections',
  listFolders: 'list_folders',
  listRequests: 'list_requests',
  searchRequests: 'search_requests',
  getEnvironment: 'get_environment',
  runRequest: 'run_request',
  runFolder: 'run_folder',
  runCollection: 'run_collection',
  runSuite: 'run_suite',
  // Tier 3 — async run polling
  getRunStatus: 'get_run_status',
  getRunSummary: 'get_run_summary',
  getFailedRequests: 'get_failed_requests',
  getRequestResult: 'get_request_result',
  diagnoseRun: 'diagnose_run',
  compareRuns: 'compare_runs',
  cancelRun: 'cancel_run',
  getRunBaseline: 'get_run_baseline',
  listRunHistory: 'list_run_history',
  listProposals: 'list_proposals',
  getProposal: 'get_proposal',
  rejectProposal: 'reject_proposal',
  // Tier 4 — variable inspection
  setVariable: 'set_variable',
  // ── Collection management ──────────────────────────────────────────────
  createCollection: 'create_collection',
  renameCollection: 'rename_collection',
  deleteCollection: 'delete_collection',
  duplicateCollection: 'duplicate_collection',
  createFolder: 'create_folder',
  deleteFolder: 'delete_folder',
  // ── Request management ─────────────────────────────────────────────────
  getRequest: 'get_request',
  createRequest: 'create_request',
  updateRequest: 'update_request',
  deleteRequest: 'delete_request',
  // ── API discovery ──────────────────────────────────────────────────────
  createRequestFromEndpoint: 'create_request_from_endpoint',
  generateTestSuite: 'generate_test_suite',
  suggestWorkflow: 'suggest_workflow',
  generateWorkflow: 'generate_workflow',
  checkDrift: 'check_drift',
  proposeUpdate: 'propose_update',
  qaApi: 'qa_api',
  reviewSuite: 'review_suite',
  // ── Script management ──────────────────────────────────────────────────
  getRequestScript: 'get_request_script',
  setRequestScript: 'set_request_script',
  // ── Ordering ───────────────────────────────────────────────────────────
  reorderCollectionItems: 'reorder_collection_items',
  // ── Suite management ───────────────────────────────────────────────────
  listSuites: 'list_suites',
  listSkills: 'list_skills',
  getSkill: 'get_skill',
  getSuite: 'get_suite',
  createSuite: 'create_suite',
  updateSuiteConfig: 'update_suite_config',
  getSuiteNode: 'get_suite_node',
  listSuiteNodePaths: 'list_suite_node_paths',
  addSuiteNode: 'add_suite_node',
  updateSuiteNode: 'update_suite_node',
  removeSuiteNode: 'remove_suite_node',
  moveSuiteNode: 'move_suite_node',
  addSuiteRequests: 'add_suite_requests',
  removeSuiteRequest: 'remove_suite_request',
  reorderSuiteRequests: 'reorder_suite_requests',
  duplicateSuite: 'duplicate_suite',
  deleteSuite: 'delete_suite',
  // ── Environment management ─────────────────────────────────────────────
  listEnvironments: 'list_environments',
  getEnvironmentVariables: 'get_environment_variables',
  selectEnvironment: 'select_environment',
  createEnvironment: 'create_environment',
  deleteEnvironment: 'delete_environment',
  setEnvironmentVariable: 'set_environment_variable',
  unsetEnvironmentVariable: 'unset_environment_variable',
  setGlobalVariable: 'set_global_variable',
  getGlobals: 'get_globals',
  // ── Documentation ──────────────────────────────────────────────────────
  listDocumentation: 'list_documentation',
  getDocumentation: 'get_documentation',
  // ── AI-native tools ────────────────────────────────────────────────────
  scaffoldCollectionFromOpenApi: 'scaffold_collection_from_openapi',
  suggestAssertions: 'suggest_assertions',
  explainFailure: 'explain_failure',  // ── Env-var extraction ─────────────────────────────────────────────────────
  suggestEnvVars: 'suggest_env_vars',
  applyEnvVars: 'apply_env_vars',
  // ── Collection enhancement ─────────────────────────────────────────────────
  getRequestsForEnhancement: 'get_requests_for_enhancement',
  applyRequestEnhancements: 'apply_request_enhancements',
  aiSuggestEnvVars: 'ai_suggest_env_vars',
  aiEnhanceCollection: 'ai_enhance_collection',
  suggestStructuralImprovements: 'suggest_structural_improvements',
  applyStructuralImprovements: 'apply_structural_improvements',
  // ── Gap-closure tools ──────────────────────────────────────────────────────
  analyzeCoverage: 'analyze_coverage',
  aiAnalyzeCoverage: 'ai_analyze_coverage',
  generateRequestFromIntent: 'generate_request_from_intent',
  designApiFromIntent: 'design_api_from_intent',
  validateAgainstSpec: 'validate_against_spec',
  validateResponseContract: 'validate_response_contract',
  generateScenarios: 'generate_scenarios',
  healAssertions: 'heal_assertions',
  applyAssertionRepair: 'apply_assertion_repair',
  generateIterationData: 'generate_iteration_data',
} as const;
