/**
 * Shared MCP tool input schemas.
 *
 * Both MCP server implementations (the embeddable core runtime and the VS Code
 * extension) expose the same tools, so they must advertise identical input
 * schemas. Keeping these in one place prevents the two sides from drifting
 * (e.g. the extension previously omitted `iterations`/`delay`/`include` for
 * collection and folder runs even though its executor supported them).
 */

import { COLLECTION_INPUT_SCHEMA, FOLDER_INPUT_SCHEMA, REQUEST_INPUT_SCHEMA, SUITE_INPUT_SCHEMA } from './mcp-input-schemas';
export { COLLECTION_INPUT_SCHEMA, FOLDER_INPUT_SCHEMA, REQUEST_INPUT_SCHEMA, SUITE_INPUT_SCHEMA } from './mcp-input-schemas';
export { GENERIC_TOOL_NAMES } from './mcp-tool-names';

import { GENERIC_TOOL_NAMES } from './mcp-tool-names';


export type GenericToolName = (typeof GENERIC_TOOL_NAMES)[keyof typeof GENERIC_TOOL_NAMES];

import { buildAiTools } from './mcp-ai-tool-schemas';
import { enumProp } from './mcp-tool-schema-helpers';

/** MCP 2025-11 tool annotations — surface hints to AI clients about safety and idempotency. */
interface ToolAnnotations {
  /** true = no side-effects (safe to call freely) */
  readOnlyHint?: boolean;
  /** true = irreversible side-effect (client should confirm before calling) */
  destructiveHint?: boolean;
  /** true = safe to retry without unintended side-effects */
  idempotentHint?: boolean;
  /** true = may interact with external systems; false = workspace-local only */
  openWorldHint?: boolean;
}

interface GenericToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: ToolAnnotations;
}

/**
 * Build the generic drill-down tool definitions. `collectionLabels` and
 * `suiteLabels` are the human-readable names injected as enums so the model can
 * only choose targets that exist.
 */
export function buildGenericTools(
  prefix: string,
  collectionLabels: readonly string[],
  suiteLabels: readonly string[]
): GenericToolDef[] {
  const collectionEnum = (req: boolean) => enumProp(
    'Name of the collection to act on.' + (req ? '' : ' Optional.'),
    collectionLabels
  );

  return [
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listCollections}`,
      description:
        'List all available HTTP Forge collections (name, description, and request count). ' +
        'Call this first to discover what collections exist, then use list_folders, list_requests or run_* tools.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listFolders}`,
      description:
        'List all folders in a collection with their full paths and request counts. ' +
        'Use this before run_folder to discover the exact folder path string to pass.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listRequests}`,
      description:
        'List the saved requests in a collection (name, HTTP method, folder, and description). ' +
        'Use this to find the exact request name before calling run_request. ' +
        'For large collections use the folder filter and offset/limit to page through results.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          folder: { type: 'string', description: 'Optional folder path to filter by (e.g. "Auth").' },
          offset: { type: 'number', description: 'Zero-based index to start from (default: 0).' },
          limit: { type: 'number', description: 'Maximum number of results to return (default: 50, max: 200).' },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.searchRequests}`,
      description:
        'Search for requests across a collection by name, URL, method, or folder path. ' +
        'Returns matching requests with their folder location. Useful for large collections.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          query: { type: 'string', description: 'Text to search for in request names, URLs, methods, and folder paths (case-insensitive).' },
        },
        required: ['collection', 'query'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getRequest}`,
      description:
        'Get the full details of a single saved request: URL, method, headers, body, auth, and scripts. ' +
        'Use this to inspect a request before editing it, or to read a script before rewriting it.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name or id. Use list_requests to find names.' },
        },
        required: ['collection', 'request'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getEnvironment}`,
      description:
        'Show the current environment variable values (merged initial + runtime pm.environment.set overrides). ' +
        'Use this to inspect variable state before running a folder, or to debug {{variable}} resolution failures.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: { type: 'string', description: 'Environment name to inspect (defaults to the currently selected environment).' },
        },
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.setVariable}`,
      description:
        'Override an environment variable for the current session. ' +
        'In the VS Code extension the change is saved to VS Code workspace storage (survives restarts, but is not in the env JSON file and not source-controlled). ' +
        'In the standalone CLI/core runtime the change is in-memory only and lost when the server restarts. ' +
        'Use set_environment_variable with scope:"permanent" to write to the env JSON file (source-controlled, works in both runtimes).',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Variable name (the part inside {{...}}).' },
          value: { type: 'string', description: 'New value to set.' },
          environment: { type: 'string', description: 'Environment to update (defaults to the currently selected environment).' },
        },
        required: ['key', 'value'],
      },
      annotations: { idempotentHint: true },
    },
    // ── Tier 3: async run polling ────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getRunStatus}`,
      description:
        'Check whether an async run is still running, completed, or failed. ' +
        'Poll this after calling run_folder/run_collection/run_suite with async:true.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Run ID returned by an async run_* call.' },
        },
        required: ['runId'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getRunSummary}`,
      description:
        'Get the pass/fail summary of a completed async run (total, passed, failed counts). ' +
        'Use after get_run_status shows "completed". ' +
        'When failures are present the response includes a failedRequests array with full details ' +
        '(method, url, requestBody, status, responseBody, failedTests) and a structured nextActions ' +
        'entry for diagnose_run. A legacy _nextStep hint is also included for compatibility.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Run ID returned by an async run_* call.' },
        },
        required: ['runId'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getFailedRequests}`,
      description:
        'Get the list of failed requests from a completed async run — the failures-first view. ' +
        'Never returns passing requests. Use this instead of get_run_summary when you need to see what broke.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Run ID returned by an async run_* call.' },
          offset: { type: 'number', description: 'Zero-based index to start from (default: 0).' },
          limit: { type: 'number', description: 'Maximum failures to return (default: 20, max: 100).' },
        },
        required: ['runId'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getRunBaseline}`,
      description: 'Resolve an explicit baseline run or infer the last compatible green run for a suite (D-02). Example: get_run_baseline({ suite: "Smoke", runId: "run-2" }).',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the test suite.', suiteLabels),
          runId: { type: 'string', description: 'Optional current run ID; the baseline is chosen before it.' },
          baselineRunId: { type: 'string', description: 'Optional explicit baseline run ID.' },
        },
        required: ['suite'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listRunHistory}`,
      description: 'List recent persisted runs for a suite with status, environment, baseline metadata, and flaky-request evidence (D-03). Example: list_run_history({ suite: "Smoke", limit: 20 }). Use a suite name from list_suites.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the test suite.', suiteLabels),
          limit: { type: 'integer', minimum: 1, maximum: 100, description: 'Maximum runs to return (default 20).' },
          offset: { type: 'integer', minimum: 0, description: 'Zero-based offset.' },
        },
        required: ['suite'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listProposals}`,
      description: 'List registered AI proposals (assertion repair, structural improvements) with state and preview metadata (C-04).',
      inputSchema: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: ['assertion_repair', 'structural_improvement'], description: 'Optional proposal kind filter.' },
          state: { type: 'string', enum: ['pending', 'applying', 'applied', 'rejected'], description: 'Optional state filter.' },
        },
        required: [],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getProposal}`,
      description: 'Get one registered AI proposal with its preview, validation and state (C-04).',
      inputSchema: {
        type: 'object',
        properties: {
          proposalId: { type: 'string', description: 'Proposal id returned by list_proposals or a preview tool.' },
        },
        required: ['proposalId'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.rejectProposal}`,
      description: 'Reject a pending registered AI proposal (C-04). Apply/reject transitions are metadata-audited; no artifact is changed.',
      inputSchema: {
        type: 'object',
        properties: {
          proposalId: { type: 'string', description: 'Proposal id to reject.' },
          reason: { type: 'string', description: 'Optional short rejection reason.' },
        },
        required: ['proposalId'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getRequestResult}`,
      description:
        'Get the full result (status, body, assertions, console output) for one specific request from an async run. ' +
        'Use after get_failed_requests to drill into a single failure.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Run ID returned by an async run_* call.' },
          request: { type: 'string', description: 'Name of the request to look up.' },
          iteration: { type: 'number', description: 'Iteration number (default: 1).' },
        },
        required: ['runId', 'request'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.cancelRun}`,
      description:
        'Request cancellation of an in-progress async run. ' +
        'Cancellation is best-effort: the currently-executing HTTP request completes normally, ' +
        'but no further requests in the run are started. ' +
        'The run status changes to "cancelled". ' +
        'Has no effect on runs that are already completed, failed, or cancelled.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Run ID returned by run_collection, run_folder, or run_suite with async:true.' },
        },
        required: ['runId'],
      },
      annotations: { idempotentHint: true },
    },
    // ── Tier 2: execution ──────────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.runRequest}`,
      description: 'Run a single saved request. Pick the collection, then the request name within it (or prefer requestId). Example: run_request({ collection: "Payments", requestId: "r1", waitMs: 5000 }).',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: {
            type: 'string',
            description: 'Name of the request to run. Use list_requests or search_requests to find names.',
          },
          requestId: {
            type: 'string',
            description: 'ID of the request (from list_requests/search_requests). Preferred over "request" name when available — avoids ambiguity with duplicate names.',
          },
          ...REQUEST_INPUT_SCHEMA.properties,
        },
        required: ['collection', 'request'],
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.runFolder}`,
      description: 'Run every request inside a folder of a collection.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          folder: { type: 'string', description: 'Folder path within the collection (e.g. "Auth/Login").' },
          ...FOLDER_INPUT_SCHEMA.properties,
        },
        required: ['collection', 'folder'],
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.runCollection}`,
      description: 'Run every request in a collection.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          ...COLLECTION_INPUT_SCHEMA.properties,
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.runSuite}`,
      description: 'Run a saved test suite. Example: run_suite({ suite: "Smoke", waitMs: 5000 }); the suite name comes from list_suites, not a suite ID.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name of the test suite to run.', suiteLabels),
          ...SUITE_INPUT_SCHEMA.properties,
        },
        required: ['suite'],
      },
      annotations: { readOnlyHint: false, openWorldHint: true },
    },
    // ── Collection management ────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.createCollection}`,
      description: 'Create a new empty collection.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Display name for the new collection.' },
        },
        required: ['name'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.renameCollection}`,
      description: 'Rename an existing collection.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          newName: { type: 'string', description: 'New display name for the collection.' },
        },
        required: ['collection', 'newName'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.deleteCollection}`,
      description: 'Permanently delete a collection and all its contents. Set confirm:true to proceed.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          confirm: { type: 'boolean', description: 'Must be true to confirm deletion.' },
        },
        required: ['collection', 'confirm'],
      },
      annotations: { destructiveHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.duplicateCollection}`,
      description: 'Clone a collection under a new name (all folders, requests, and scripts are copied).',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          newName: { type: 'string', description: 'Name for the duplicated collection.' },
        },
        required: ['collection', 'newName'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.createFolder}`,
      description: 'Create a folder inside a collection (optionally nested inside another folder).',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          name: { type: 'string', description: 'Display name for the new folder.' },
          parentFolder: { type: 'string', description: 'Slash-separated folder path or folder id of the parent. Omit to create at collection root.' },
        },
        required: ['collection', 'name'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.deleteFolder}`,
      description: 'Delete a folder and all its requests. Set confirm:true to proceed.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          folder: { type: 'string', description: 'Slash-separated folder path or folder id to delete.' },
          confirm: { type: 'boolean', description: 'Must be true to confirm deletion.' },
        },
        required: ['collection', 'folder', 'confirm'],
      },
      annotations: { destructiveHint: true },
    },
    // ── Request management ───────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.createRequest}`,
      description: 'Create a new HTTP request inside a collection (optionally inside a folder).',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          folder: { type: 'string', description: 'Folder path or id. Omit to add at collection root.' },
          name: { type: 'string', description: 'Display name for the request.' },
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], description: 'HTTP method.' },
          url: { type: 'string', description: 'Request URL, may include {{variable}} placeholders.' },
          headers: { type: 'object', description: 'Key/value header map.', additionalProperties: { type: 'string' } },
          body: { type: 'string', description: 'Raw request body (JSON, text, etc.).' },
          description: { type: 'string', description: 'Human-readable description.' },
        },
        required: ['collection', 'name', 'method', 'url'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.createRequestFromEndpoint}`,
      description:
        'Scan a backend project from source code (no OpenAPI involved) and create a working HTTP Forge ' +
        'request from one discovered endpoint. Returns the created request with a provenance label ' +
        '(framework, source file:line, confidence).',
      inputSchema: {
        type: 'object',
        properties: {
          projectPath: { type: 'string', description: 'Project root to scan (default: workspace folder).' },
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'], description: 'HTTP method of the endpoint to select.' },
          path: { type: 'string', description: 'Path expression of the endpoint to select (e.g. /api/users/{id}).' },
          endpointId: { type: 'string', description: 'Discovery endpoint id (from a prior scan) — preferred over method+path when available.' },
          collection: collectionEnum(true),
          name: { type: 'string', description: 'Display name for the created request (default: derived from the endpoint).' },
          baseUrl: { type: 'string', description: 'Optional base URL to prefix the discovered path with (e.g. https://api.example.com).' },
          sampleData: { type: 'boolean', description: 'Pre-fill the request body with a sample JSON derived from the discovered schema (default: false).' },
        },
        required: ['collection'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.generateTestSuite}`,
      description:
        'Scan a backend project from source code and generate a runnable test suite (`.suite.json`) ' +
        'with one request node per discovered endpoint, each asserting the discovered status code. ' +
        'Requests are created in the target collection first. Generated suites are tagged ' +
        'ai_generated:true and derived_from:<endpointId> for drift detection.',
      inputSchema: {
        type: 'object',
        properties: {
          projectPath: { type: 'string', description: 'Project root to scan (default: workspace folder).' },
          collection: collectionEnum(true),
          name: { type: 'string', description: 'Suite name (default: "Generated from discovery").' },
          baseUrl: { type: 'string', description: 'Optional base URL to prefix discovered paths (e.g. https://api.example.com).' },
          assertBodySchema: { type: 'boolean', description: 'Also assert JSON array response bodies (default: false).' },
          dryRun: { type: 'boolean', description: 'Return the generated suite without saving or creating requests (default: false).' },
        },
        required: ['collection'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.suggestWorkflow}`,
      description:
        'Analyze discovered endpoints from a backend project (no OpenAPI involved) and suggest cross-request ' +
        'workflow chains (auth: token-producer → protected endpoints; CRUD: create → id-scoped operations). ' +
        'Returns the chains without creating anything — call generate_workflow to persist them as a suite.',
      inputSchema: {
        type: 'object',
        properties: {
          projectPath: { type: 'string', description: 'Project root to scan (default: workspace folder).' },
        },
        required: [],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.generateWorkflow}`,
      description:
        'Create requests for every endpoint of a project in the target collection, then generate a test suite ' +
        'whose flow-graph encodes the discovered workflow chains (auth + CRUD) using request/if/script nodes. ' +
        'Generated suites are tagged ai_generated:true and derived_from:<endpointId>.',
      inputSchema: {
        type: 'object',
        properties: {
          projectPath: { type: 'string', description: 'Project root to scan (default: workspace folder).' },
          collection: collectionEnum(true),
          name: { type: 'string', description: 'Suite name (default: "Generated workflow suite").' },
          baseUrl: { type: 'string', description: 'Optional base URL to prefix discovered paths (e.g. https://api.example.com).' },
          dryRun: { type: 'boolean', description: 'Return the generated suite without saving or creating requests (default: false).' },
        },
        required: ['collection'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.checkDrift}`,
      description:
        'Check whether a backend project has drifted since its discovery index was built. ' +
        'In git work trees, compares the git HEAD hash; otherwise degrades to source-file mtime vs ' +
        'scannedAt. Returns per-project status (current/stale/unknown) — a stale project should be ' +
        're-scanned (create_request_from_endpoint / generate_test_suite) and regenerated artifacts ' +
        '3-way diffed against user edits.',
      inputSchema: {
        type: 'object',
        properties: {
          projectPath: { type: 'string', description: 'Project root to check (default: workspace folder).' },
        },
        required: [],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.proposeUpdate}`,
      description:
        'Phase 2b loop: given a set of stale endpoint ids (from check_drift) and the generated suites ' +
        'that reference them via derived_from, propose a regeneration for each affected suite. Returns a ' +
        '3-way diff (base vs current vs regenerated) and flags conflicts when user edits overlap ' +
        'regeneration (those require developer approval — never auto-resolved). Set apply:true to compute ' +
        'the merged content for non-conflicting proposals (the Developer approves step).',
      inputSchema: {
        type: 'object',
        properties: {
          staleEndpointIds: { type: 'array', items: { type: 'string' }, description: 'Endpoint ids that drifted (e.g. from check_drift).' },
          suites: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string' },
                name: { type: 'string' },
                currentContent: { type: 'string', description: 'Current suite content on disk (may include user edits).' },
                derivedFrom: { type: 'array', items: { type: 'string' } },
              },
              required: ['id', 'currentContent', 'derivedFrom'],
            },
          },
          baseContent: { type: 'object', description: 'Map of suiteId → last-generated content.' },
          regeneratedContent: { type: 'object', description: 'Map of suiteId → freshly regenerated content.' },
          apply: { type: 'boolean', description: 'Compute merged content for non-conflicting proposals (default: false).' },
        },
        required: ['staleEndpointIds', 'suites', 'baseContent', 'regeneratedContent'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.qaApi}`,
      description:
        'One-shot API quality gate: discover endpoints from backend source code, generate (or reuse) ' +
        'requests in the target collection, run the deterministic QA suite against a live server, and ' +
        'report per-endpoint results. Requests are matched by method + path and reused across runs — ' +
        'reruns create nothing new unless the source changed. Returns a report with status ' +
        '(pass/fail/drift/dry-run), counts, per-endpoint expected-vs-actual statuses, drift info, and ' +
        'low-confidence discoveries. Set dryRun:true to preview the plan without writing or running.',
      inputSchema: {
        type: 'object',
        properties: {
          projectPath: { type: 'string', description: 'Project root to scan (default: workspace folder).' },
          collection: collectionEnum(true),
          environment: { type: 'string', description: 'Environment for variable resolution (default: selected).' },
          baseUrl: { type: 'string', description: 'Running server to execute against (required unless dryRun is true).' },
          variables: { type: 'object', description: 'Extra variables injected into every request (e.g. auth tokens).' },
          framework: { type: 'string', description: 'Restrict discovery (express, nestjs, fastify, lambda, spring, fastapi).' },
          dryRun: { type: 'boolean', description: 'Preview the plan without creating requests or running (default: false).' },
          aiAssertions: { type: 'boolean', description: 'Propose LLM-written assertions after the run; advisory only (default: false).' },
          failOnDrift: { type: 'boolean', description: 'Return drift status instead of proceeding when the project moved (default: false).' },
          storedGitHash: { type: 'string', description: 'Git HEAD from a prior scan (enables git-based drift).' },
          storedScannedAt: { type: 'string', description: 'Scan time from a prior scan (enables mtime-based drift).' },
        },
        required: ['collection'],
      },
      annotations: { idempotentHint: true, openWorldHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.reviewSuite}`,
      description:
        'Phase 3 review gate: run deterministic review rules over a completed suite run ' +
        '(suite + run-results) and return a structured ReviewReport with findings at ' +
        'error/warn/info severity. Rules are pure and repeatable (response leaks, server ' +
        'errors, failed assertions, DELETE!=204, missing assertions, unhandled 401/403, slow ' +
        'responses). When an AI provider is configured, the report is enriched with prose ' +
        'recommendations — the rules never depend on the LLM. Use as a CI/PR gate: fail on ' +
        'summary.pass === false (errors present).',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Run id from run_suite / run_collection (must be completed).' },
          suiteId: { type: 'string', description: 'Optional suite id/label to carry suite context into the review.' },
          slowResponseMs: { type: 'number', description: 'Slow-response threshold in ms (default: 2000).' },
        },
        required: ['runId'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.updateRequest}`,
      description: 'Update fields on an existing request (partial update — omit fields to keep current values). Example: update_request({ collection: "Payments", request: "Get User", name: "Get User v2" }); use list_requests to get the exact request name or id.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name or id.' },
          name: { type: 'string', description: 'New display name.' },
          method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] },
          url: { type: 'string' },
          headers: { type: 'object', additionalProperties: { type: 'string' } },
          body: { type: 'string' },
          description: { type: 'string' },
        },
        required: ['collection', 'request'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.deleteRequest}`,
      description: 'Remove a request from a collection. Set confirm:true to proceed.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name or id to delete.' },
          confirm: { type: 'boolean', description: 'Must be true to confirm deletion.' },
        },
        required: ['collection', 'request', 'confirm'],
      },
      annotations: { destructiveHint: true },
    },
    // ── Script management ────────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getRequestScript}`,
      description: 'Read the pre-request or post-response script of a request.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name or id.' },
          phase: { type: 'string', enum: ['pre-request', 'post-response'], description: 'Which script phase to read.' },
        },
        required: ['collection', 'request', 'phase'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.setRequestScript}`,
      description: 'Write or replace the pre-request or post-response script of a request.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name or id.' },
          phase: { type: 'string', enum: ['pre-request', 'post-response'], description: 'Which script phase to write.' },
          script: { type: 'string', description: 'Full JavaScript source to write.' },
        },
        required: ['collection', 'request', 'phase', 'script'],
      },
      annotations: { idempotentHint: true },
    },
    // ── Ordering ─────────────────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.reorderCollectionItems}`,
      description: 'Set the execution/display order of direct children of a collection root or folder. Items not listed are appended at the end.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          folder: { type: 'string', description: 'Folder path or id. Omit to reorder collection root.' },
          order: { type: 'array', items: { type: 'string' }, description: 'Ordered list of item names or ids.' },
        },
        required: ['collection', 'order'],
      },
      annotations: { idempotentHint: true },
    },
    // ── Suite management ─────────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listSuites}`,
      description: 'List all test suites with name, id, request count, and configuration summary.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getSuite}`,
      description: 'Get full details of a test suite including flow nodes (suite.nodes) and a flattened request list.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the test suite.', suiteLabels),
        },
        required: ['suite'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.createSuite}`,
      description: 'Create a new test suite (empty, pre-populated from a collection/folder, or initialized with an explicit flow nodes graph).',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Display name for the new suite.' },
          description: { type: 'string', description: 'Optional description.' },
          fromCollection: { type: 'string', description: 'Collection name or id to seed the suite from (all requests in execution order).' },
          fromFolder: { type: 'string', description: 'Folder path within fromCollection to seed from.' },
          nodes: { type: 'array', items: { type: 'object' }, description: 'Optional full suite.nodes graph. If provided, this becomes the suite flow definition.' },
          iterations: { type: 'number', description: 'Number of iterations (default: 1).' },
          stopOnError: { type: 'boolean', description: 'Stop on first failure (default: false).' },
          delayBetweenRequests: { type: 'number', description: 'Milliseconds delay between requests (default: 0).' },
        },
        required: ['name'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.updateSuiteConfig}`,
      description: "Change a suite's name/description/run configuration and optionally replace the full suite.nodes flow graph.",
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite to update.', suiteLabels),
          name: { type: 'string', description: 'New display name.' },
          description: { type: 'string', description: 'New description.' },
          nodes: { type: 'array', items: { type: 'object' }, description: 'Optional full suite.nodes graph replacement.' },
          iterations: { type: 'number' },
          stopOnError: { type: 'boolean' },
          delayBetweenRequests: { type: 'number' },
        },
        required: ['suite'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getSuiteNode}`,
      description: 'Get a single suite flow node by path (for example: "2.then.0" or "1.cases.0.nodes.1").',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          path: { type: 'string', description: 'Node path to read (dot notation).' },
        },
        required: ['suite', 'path'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listSuiteNodePaths}`,
      description: 'List all node paths and editable branch-array paths for a suite flow graph. Use before add/update/remove/move_suite_node.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          includeBranches: { type: 'boolean', description: 'Include branch-array paths (default: true).' },
        },
        required: ['suite'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.addSuiteNode}`,
      description: 'Add a flow node to a suite. Insert at root or into a branch array of a parent node.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          node: { type: 'object', description: 'Node object to insert (request/script/if/switch/for/while/block).' },
          parentPath: { type: 'string', description: 'Optional parent node path (for example: "2" or "1.cases.0"). Omit to insert at root.' },
          branch: { type: 'string', description: 'Branch array on parent node (for example: "nodes", "then", "else", "default", "cases.0.nodes"). Required when parentPath is provided.' },
          index: { type: 'number', description: 'Optional insertion index inside target array. Omit to append.' },
        },
        required: ['suite', 'node'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.updateSuiteNode}`,
      description: 'Replace a flow node at a specific path in suite.nodes.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          path: { type: 'string', description: 'Node path to replace (for example: "0" or "2.then.1").' },
          node: { type: 'object', description: 'Full replacement node object.' },
        },
        required: ['suite', 'path', 'node'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.removeSuiteNode}`,
      description: 'Remove a flow node at a specific path from suite.nodes.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          path: { type: 'string', description: 'Node path to remove (for example: "0" or "2.else.0").' },
        },
        required: ['suite', 'path'],
      },
      annotations: { destructiveHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.moveSuiteNode}`,
      description: 'Move a flow node from one path to another parent/branch/index within suite.nodes.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          fromPath: { type: 'string', description: 'Source node path (for example: "1.then.0").' },
          toParentPath: { type: 'string', description: 'Optional destination parent node path. Omit to move to root.' },
          toBranch: { type: 'string', description: 'Destination branch array on parent node. Required when toParentPath is provided.' },
          toIndex: { type: 'number', description: 'Optional destination index in target array. Omit to append.' },
        },
        required: ['suite', 'fromPath'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.addSuiteRequests}`,
      description: 'Legacy compatibility helper. Add one or more request nodes at the suite root, using the same insertion semantics as add_suite_node with type:"request".',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          requests: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                collection: { type: 'string', description: 'Collection name or id.' },
                request: { type: 'string', description: 'Request name or id.' },
              },
              required: ['collection', 'request'],
            },
            description: 'Requests to add.',
          },
          insertAt: { type: 'number', description: 'Zero-based root nodes-array index to insert at. Omit to append at end.' },
        },
        required: ['suite', 'requests'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.removeSuiteRequest}`,
      description: 'Remove a request from a request-only root suite by position (0-based) or by name. For flow suites, edit nodes via get_suite/update_suite_config.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          index: { type: 'number', description: 'Zero-based position in the suite requests list.' },
          request: { type: 'string', description: 'Request name to remove (used if index is not provided).' },
        },
        required: ['suite'],
      },
      annotations: { destructiveHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.reorderSuiteRequests}`,
      description: 'Reorder requests in a request-only root suite. Requests not listed are moved to the end. For flow suites, edit nodes via get_suite/update_suite_config.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite.', suiteLabels),
          order: { type: 'array', items: { type: 'string' }, description: 'Ordered list of request names.' },
        },
        required: ['suite', 'order'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.duplicateSuite}`,
      description: 'Clone an existing suite under a new name.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite to clone.', suiteLabels),
          newName: { type: 'string', description: 'Name for the duplicated suite.' },
        },
        required: ['suite', 'newName'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.deleteSuite}`,
      description: 'Delete a test suite permanently. Set confirm:true to proceed.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: enumProp('Name or id of the suite to delete.', suiteLabels),
          confirm: { type: 'boolean', description: 'Must be true to confirm deletion.' },
        },
        required: ['suite', 'confirm'],
      },
      annotations: { destructiveHint: true },
    },
    // ── Environment management ───────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listEnvironments}`,
      description: 'List all environments with their variable keys (values hidden). Use get_environment_variables to see values.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getEnvironmentVariables}`,
      description: 'Get the resolved (merged file + session overrides) variables for an environment.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: { type: 'string', description: 'Environment name (defaults to active environment).' },
        },
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.selectEnvironment}`,
      description: 'Set the active environment for all subsequent run_* calls in this session.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: { type: 'string', description: 'Name of the environment to activate.' },
        },
        required: ['environment'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.createEnvironment}`,
      description: 'Create a new environment file, optionally pre-populated with variables.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Environment name (becomes the filename).' },
          variables: { type: 'object', description: 'Initial key/value variable map.', additionalProperties: { type: 'string' } },
        },
        required: ['name'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.deleteEnvironment}`,
      description: 'Delete an environment file permanently. Set confirm:true to proceed.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: { type: 'string', description: 'Environment name to delete.' },
          confirm: { type: 'boolean', description: 'Must be true to confirm deletion.' },
        },
        required: ['environment', 'confirm'],
      },
      annotations: { destructiveHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.setEnvironmentVariable}`,
      description:
        'Set a variable in an environment. ' +
        'Scope "session" (default) is in-memory only and always temporary (both runtimes). ' +
        'Scope "permanent" writes to the env JSON config file — source-controlled and shared with the CLI runtime.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: { type: 'string', description: 'Environment name (defaults to active environment).' },
          key: { type: 'string', description: 'Variable name.' },
          value: { type: 'string', description: 'New value.' },
          scope: { type: 'string', enum: ['session', 'permanent'], description: 'Storage scope. "permanent" writes to disk.' },
        },
        required: ['key', 'value'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.unsetEnvironmentVariable}`,
      description: 'Remove a session-scoped variable override, restoring the file value.',
      inputSchema: {
        type: 'object',
        properties: {
          environment: { type: 'string', description: 'Environment name (defaults to active environment).' },
          key: { type: 'string', description: 'Variable name to unset.' },
        },
        required: ['key'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.setGlobalVariable}`,
      description:
        'Set a global variable visible across all environments. ' +
        'Scope "session" (default) is in-memory only and lost on restart (both runtimes). ' +
        'Scope "permanent" writes to _global.json — source-controlled and shared with the CLI runtime.',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Global variable name.' },
          value: { type: 'string', description: 'Value to set.' },
          scope: { type: 'string', enum: ['session', 'permanent'], description: 'Storage scope. "permanent" writes to _global.json.' },
        },
        required: ['key', 'value'],
      },
      annotations: { idempotentHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getGlobals}`,
      description: 'Return all global variables (merged _global.json + runtime pm.globals.set() values).',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    ...buildAiTools(prefix, collectionLabels, suiteLabels),
  ];
}
