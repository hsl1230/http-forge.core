import { GENERIC_TOOL_NAMES } from './mcp-tool-names';
import { enumProp } from './mcp-tool-schema-helpers';

export function buildAiTools(
  prefix: string,
  collectionLabels: readonly string[],
  suiteLabels: readonly string[]
): any[] {
  const collectionEnum = (req: boolean) => enumProp(
    'Name of the collection to act on.' + (req ? '' : ' Optional.'),
    collectionLabels
  );
  const suiteEnum = (req: boolean) => enumProp(
    'Name of the suite to act on.' + (req ? '' : ' Optional.'),
    suiteLabels
  );

  return [
    // ── AI-native tools ──────────────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.diagnoseRun}`,
      description:
        'Classify failures from a completed async run using deterministic signals. ' +
        'Returns the shared MCP result envelope with bounded failure categories, confidence, stable evidence IDs, body-shape excerpts, and suggested next actions; raw request and response body values are omitted. ' +
        'Optionally set includeNarrative:true to send only the bounded deterministic cluster summaries (no request/response values) to the configured AI provider for an additive summary. ' +
        'Call with a runId returned by an async run_* tool. Page large runs with offset and limit; follow nextActions to fetch another diagnosis page. Example: diagnose_run({ runId: "run-123", limit: 20 }). Use runId, not a request name.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: { type: 'string', description: 'Run ID returned by an async run_* call.' },
          baselineRunId: { type: 'string', description: 'Optional persisted baseline run ID to report with the diagnosis.' },
          offset: { type: 'integer', minimum: 0, description: 'Zero-based failure offset (default: 0).' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Failures to diagnose on this page (default: 50, maximum: 50).' },
          includeNarrative: {
            type: 'boolean',
            description: 'Opt in to an AI summary of bounded failure categories and counts. No request/response values are sent. Default false.',
          },
        },
        required: ['runId'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.compareRuns}`,
      description:
        'Compare two completed persisted runs for the same suite. Reports pass/fail, HTTP status, failed assertion count, response-shape, and material latency changes with value-safe evidence. Example: compare_runs({ suite: "Smoke", baselineRunId: "run-1", currentRunId: "run-2" }). ' +
        'Two runs can show an outcome change but cannot establish flakiness; that requires comparable run history.',
      inputSchema: {
        type: 'object',
        properties: {
          suite: suiteEnum(true),
          baselineRunId: { type: 'string', description: 'Optional persisted baseline run ID; omit to infer the last compatible green run.' },
          currentRunId: { type: 'string', description: 'Persisted current run ID from suite history.' },
          offset: { type: 'integer', minimum: 0, description: 'Zero-based difference offset (default: 0).' },
          limit: { type: 'integer', minimum: 1, maximum: 50, description: 'Differences to return (default: 50, maximum: 50).' },
        },
        required: ['suite', 'currentRunId'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.scaffoldCollectionFromOpenApi}`,
      description:
        'Import an OpenAPI 3.0 spec (JSON or YAML) and scaffold a complete HTTP Forge collection from it. ' +
        'All operations become requests grouped by tag/path. An optional environment is created from the server URL. ' +
        'Returns the new collection id and name. Use this to quickly bootstrap API testing from a spec file.',
      inputSchema: {
        type: 'object',
        properties: {
          specPath: {
            type: 'string',
            description: 'Absolute or workspace-relative path to the OpenAPI 3.0 JSON or YAML file.',
          },
          collectionName: {
            type: 'string',
            description: 'Override the collection name (defaults to the spec title).',
          },
          environmentName: {
            type: 'string',
            description: 'Name for the generated environment that contains the server base URL. Omit to skip environment creation.',
          },
        },
        required: ['specPath'],
      },
      annotations: { idempotentHint: false },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.suggestAssertions}`,
      description:
        'Analyse the last execution history for a request and suggest pm.test() assertions to add to its post-response script. ' +
        'Covers status code, response time, required JSON fields, Content-Type header, and schema conformance. ' +
        'Returns an array of ready-to-paste JavaScript test snippets and a rationale for each. ' +
        'Example: pm.test("Status is 200", () => pm.response.to.have.status(200)); pm.test("Has id", () => pm.expect(pm.response.json()[0]).to.have.property("id"));',
      inputSchema: {
        type: 'object',
        properties: {
          collection: {
            type: 'string',
            description: 'Collection name or id that owns the request.',
          },
          request: {
            type: 'string',
            description: 'Request name or id to analyse.',
          },
          environment: {
            type: 'string',
            description: 'Environment used when the run was recorded (defaults to active environment).',
          },
          maxSuggestions: {
            type: 'number',
            description: 'Cap the number of suggestions returned (default: 10).',
          },
        },
        required: ['collection', 'request'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.explainFailure}`,
      description:
        'Explain why a specific request failed in a recent run. ' +
        'Returns the full request (URL, method, headers, body), the response received (status, headers, body), ' +
        'all assertion results, any script errors, and a plain-English diagnosis with suggested fixes. ' +
        'Provide either runId (from a prior run_suite/run_collection call) + request name, ' +
        'or the collection and request names to pull the most recent history entry.',
      inputSchema: {
        type: 'object',
        properties: {
          runId: {
            type: 'string',
            description: 'MCP run id (from run_suite or run_collection). Mutually exclusive with collection+request history lookup.',
          },
          collection: {
            type: 'string',
            description: 'Collection name or id. Required when runId is omitted.',
          },
          request: {
            type: 'string',
            description: 'Request name or id.',
          },
          iteration: {
            type: 'number',
            description: 'Iteration number within the run (default: 1).',
          },
        },
      },
      annotations: { readOnlyHint: true },
    },

    // ── Env-var extraction ───────────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.suggestEnvVars}`,
      description:
        'Scan a collection for hardcoded values (API keys, base URLs, tokens, tenant IDs) that should ' +
        'become environment variables.\n\n' +
        'Returns:\n' +
        '  • heuristicSuggestions — values identified by pattern-matching rules (ready to apply)\n' +
        '  • requestSummary — full list of requests with their URLs, headers, and body excerpts for you to analyze\n\n' +
        'After reviewing the summary, call apply_env_vars with your combined list of {value, varName} pairs ' +
        'to replace the hardcoded values throughout the collection.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          minOccurrences: {
            type: 'number',
            description: 'Minimum number of requests a value must appear in to be included in heuristic suggestions (default: 1).',
          },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.applyEnvVars}`,
      description:
        'Replace hardcoded values with {{VAR_NAME}} placeholders throughout a collection and optionally ' +
        'write the original values to an environment. ' +
        'Call suggest_env_vars first to get the list of candidates, then call this tool with your final selections.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          suggestions: {
            type: 'array',
            description: 'Values to replace.',
            items: {
              type: 'object',
              properties: {
                value: { type: 'string', description: 'Exact hardcoded value to replace.' },
                varName: { type: 'string', description: 'Variable name to use — the part inside {{...}}, e.g. BASE_URL.' },
              },
              required: ['value', 'varName'],
            },
          },
          environment: {
            type: 'string',
            description: 'Environment to write original values to (defaults to the active environment). Omit to skip writing to env.',
          },
        },
        required: ['collection', 'suggestions'],
      },
      annotations: { destructiveHint: false, idempotentHint: true },
    },

    // ── Collection enhancement ────────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getRequestsForEnhancement}`,
      description:
        'Get a paginated batch of request details — method, URL, headers, current body, and test script — ' +
        'ready for you to write realistic example bodies and assertion test scripts.\n\n' +
        'Typical workflow:\n' +
        '  1. Call this tool to read a batch of requests.\n' +
        '  2. For each request write a realistic body (JSON/form) and a pm.test() script.\n' +
        '  3. Call apply_request_enhancements with your results.\n' +
        '  4. Repeat with the next offset until all requests are enhanced.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          offset: { type: 'number', description: 'Zero-based index of the first request to return (default: 0).' },
          limit: { type: 'number', description: 'Number of requests per batch (default: 10, max: 30).' },
          folder: { type: 'string', description: 'Optional folder path to restrict to.' },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.applyRequestEnhancements}`,
      description:
        'Apply AI-generated body examples and/or post-response test scripts to one or more requests in a collection. ' +
        'Call get_requests_for_enhancement first to obtain request IDs and current state.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          enhancements: {
            type: 'array',
            description: 'List of request enhancements to apply.',
            items: {
              type: 'object',
              properties: {
                requestId: { type: 'string', description: 'Request id from get_requests_for_enhancement.' },
                body: { type: 'string', description: 'New raw (JSON) body string to set. Omit to leave body unchanged.' },
                testScript: { type: 'string', description: 'Post-response test script (pm.test() calls). Omit to leave script unchanged.' },
              },
              required: ['requestId'],
            },
          },
        },
        required: ['collection', 'enhancements'],
      },
      annotations: { idempotentHint: true },
    },

    // ── AI-native agentic tools ───────────────────────────────────────────────
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.aiSuggestEnvVars}`,
      description:
        'AGENTIC TOOL — Scan a collection for hardcoded values and immediately apply AI-selected environment variable replacements.\n\n' +
        'This tool returns request data AND a structured task. You MUST:\n' +
        '  1. Review task.requestSummary — find ALL hardcoded values: API keys/tokens, base URLs, tenant IDs, user IDs, hostnames, secrets.\n' +
        '  2. Combine task.heuristicSuggestions with your own findings.\n' +
        '  3. Call apply_env_vars with the complete list and dryRun:true, then show the user the returned diff.\n' +
        '  4. When the user approves, repeat the same call without dryRun and with the returned previewHash.\n\n' +
        'Writes are preview-bound: apply_env_vars refuses to write without a previewHash from step 3.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          environment: {
            type: 'string',
            description: 'Target environment to write original values to (defaults to active env).',
          },
          minOccurrences: {
            type: 'number',
            description: 'Minimum occurrences for heuristic pre-suggestions (default: 1).',
          },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.aiEnhanceCollection}`,
      description:
        'AGENTIC TOOL — Enhance a collection by writing realistic example bodies and pm.test() assertion scripts for each request.\n\n' +
        'This tool returns request details AND a structured task. You MUST:\n' +
        '  1. For each request in task.requests:\n' +
        '     a. Write a realistic JSON body (or form body) if the request sends data (POST/PUT/PATCH).\n' +
        '     b. Write pm.test() assertion scripts: status code, response schema, key fields.\n' +
        '  2. Call apply_request_enhancements with all your results and dryRun:true, then show the user the returned diff.\n' +
        '  3. When the user approves, repeat the same call without dryRun and with the returned previewHash.\n' +
        '  4. If task.hasMore is true, call ai_enhance_collection again with task.nextOffset to continue.\n\n' +
        'Writes are preview-bound: apply_request_enhancements refuses to write without a previewHash from step 2.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          offset: { type: 'number', description: 'Zero-based page offset (default: 0).' },
          limit: { type: 'number', description: 'Requests per page (default: 10, max: 20).' },
          folder: { type: 'string', description: 'Restrict to requests inside this folder path.' },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },

    // ── Gap-closure tools ────────────────────────────────────────────────────

    // analyze_coverage — deterministic, no LLM
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.analyzeCoverage}`,
      description:
        'Analyse test assertion coverage across a collection. ' +
        'Returns per-request: whether it has a post-response test script, how many pm.test() calls it contains, ' +
        'and a collection-level summary (covered %, request count). ' +
        'Pass specPath to also compare collection requests against an OpenAPI spec and surface untested operations. ' +
        'No AI required — results are deterministic.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          specPath: {
            type: 'string',
            description: 'Optional path to an OpenAPI 3.0 spec (.json/.yaml). If provided, lists operations in the spec that have no matching request in the collection.',
          },
          folder: { type: 'string', description: 'Restrict analysis to requests inside this folder path.' },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },

    // ai_analyze_coverage — agentic, drives scenario generation
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.aiAnalyzeCoverage}`,
      description:
        'AGENTIC TOOL — Analyse coverage gaps and immediately drive the AI to fill them.\n\n' +
        'This tool returns coverage data AND a structured task. You MUST:\n' +
        '  1. Review task.untestedRequests (no assertions) and task.untestedOperations (no request at all).\n' +
        '  2. For untestedRequests: call ai_enhance_collection to add assertions.\n' +
        '  3. For untestedOperations: call generate_scenarios to create negative/edge-case requests.\n' +
        '  4. Start with the highest-impact gap. Writes made by those tools are preview-bound: preview with dryRun:true and apply with the returned previewHash.\n\n' +
        'Self-continuing workflow: after each tool call check coverage again and continue until gaps are closed.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          specPath: {
            type: 'string',
            description: 'Optional path to an OpenAPI 3.0 spec to detect untested operations.',
          },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },

    // generate_request_from_intent — agentic natural language authoring
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.generateRequestFromIntent}`,
      description:
        'AGENTIC TOOL — Create a new request from a plain-English description of what to test.\n\n' +
        'This tool returns collection context AND a structured task. You MUST:\n' +
        '  1. Determine: method, URL (using existing {{vars}} from the collection), headers, body, and expected status.\n' +
        '  2. Call create_request with the resolved details.\n' +
        '  3. Call set_request_script (phase: "post-response") with pm.test() assertions and dryRun:true, then apply it with the returned previewHash.\n' +
        '  4. Writes that change existing content are preview-bound; show the user the diff before applying.\n\n' +
        'Example intents: "Test that creating a user with a duplicate email returns 409", ' +
        '"Verify that GET /orders without auth returns 401".',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          intent: {
            type: 'string',
            description: 'Plain-English description of what to test. Be specific about the scenario and expected outcome.',
          },
          folder: { type: 'string', description: 'Optional folder path to create the request inside.' },
        },
        required: ['collection', 'intent'],
      },
      annotations: { readOnlyHint: true },
    },

    // design_api_from_intent — architect a whole API from a plain-English intent
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.designApiFromIntent}`,
      description:
        'AGENTIC TOOL — Design a complete REST API from a plain-English intent (Phase 4 / Layer 8).\n\n' +
        'Runs the full architect flow in one call: the AI designs an OpenAPI 3.0 spec ' +
        '(endpoints + DTO schemas + auth), it is imported as a new collection, and the ' +
        'package is generated — a test suite (one node per endpoint asserting the ' +
        'designed status code), a legacy .flow.js artifact, discovered workflow chains (auth/CRUD), ' +
        'markdown docs, and a round-trip OpenAPI export. Everything is tagged ai_generated:true.\n\n' +
        'By default only the collection is persisted (the design artifact) and the rest of ' +
        'the package is returned for review. Pass "apply": true to ALSO persist the suite ' +
        '(and any requested byproducts) as part of the approve flow.\n\n' +
        'Requires an AI provider (OPENAI_API_KEY or ANTHROPIC_API_KEY) on the MCP server.\n\n' +
        'Example intents: "I need a shopping cart", "a todo list", "team chat with auth".',
      inputSchema: {
        type: 'object',
        properties: {
          intent: {
            type: 'string',
            description: 'Plain-English description of the API you want designed. Be specific about the resource model and features.',
          },
          collectionName: {
            type: 'string',
            description: 'Name for the designed collection/API (default: derived from the spec).',
          },
          baseUrl: {
            type: 'string',
            description: 'Base URL for the designed API (default: http://localhost:3000).',
          },
          environmentName: {
            type: 'string',
            description: 'Environment name to create with the server URL (optional).',
          },
          apply: {
            type: 'boolean',
            description: 'When true, also persist the generated suite (and write byproducts) — the approve step.',
          },
          flowOut: {
            type: 'string',
            description: 'When apply is true, write the legacy .flow.js artifact to this workspace-relative path (the standalone flow runner is archived).',
          },
          docsOut: {
            type: 'string',
            description: 'When apply is true, write the markdown docs to this workspace-relative path.',
          },
          openapiOut: {
            type: 'string',
            description: 'When apply is true, write the round-trip OpenAPI document to this workspace-relative path.',
          },
        },
        required: ['intent'],
      },
      annotations: { readOnlyHint: false, idempotentHint: true },
    },

    // validate_response_contract — D-04 deterministic response-vs-OpenAPI schema validation
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.validateResponseContract}`,
      description:
        'Validate a JSON response body against an OpenAPI success-response schema deterministically. ' +
        'Reuses the existing JSON-schema validator and returns bounded schema-path errors. Example: ' +
        'validate_response_contract({ specPath: "openapi.json", method: "GET", path: "/users/1", responseBody: "{}" }).',
      inputSchema: {
        type: 'object',
        properties: {
          specPath: { type: 'string', description: 'Absolute or workspace-relative OpenAPI JSON/YAML path.' },
          method: { type: 'string', description: 'HTTP method.' },
          path: { type: 'string', description: 'Request path as present in the spec.' },
          responseBody: { description: 'Response body (JSON string or parsed object).' },
          statusCode: { type: 'integer', description: 'Optional status code; defaults to the first 2xx response.' },
        },
        required: ['specPath', 'method', 'path', 'responseBody'],
      },
      annotations: { readOnlyHint: true },
    },
    // validate_against_spec — deterministic spec drift detection
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.validateAgainstSpec}`,
      description:
        'Compare a collection against an OpenAPI 3.0 spec and report coverage gaps and structural mismatches. ' +
        'Returns: (1) spec operations that have no matching collection request, ' +
        '(2) collection requests that match a spec operation but have no assertions, ' +
        '(3) requests that use URLs or methods not present in the spec. ' +
        'No AI required — results are deterministic. Use ai_analyze_coverage for an agentic follow-up.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          specPath: {
            type: 'string',
            description: 'Path to an OpenAPI 3.0 spec file (.json, .yaml, or .yml). Relative paths are resolved from the workspace folder.',
          },
        },
        required: ['collection', 'specPath'],
      },
      annotations: { readOnlyHint: true },
    },

    // generate_scenarios — agentic negative/edge-case test generation
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.generateScenarios}`,
      description:
        'AGENTIC TOOL — Generate negative and edge-case test scenarios for one or all requests in a collection.\n\n' +
        'This tool returns request details AND a structured task. You MUST:\n' +
        '  1. For each request in task.requests, generate scenario variants:\n' +
        '     - Missing required fields → expect 400/422\n' +
        '     - Invalid field types/formats → expect 400/422\n' +
        '     - No authorization header → expect 401\n' +
        '     - Wrong role/scope → expect 403\n' +
        '     - Non-existent resource → expect 404\n' +
        '     - Boundary values (empty string, max-length, zero, negative numbers)\n' +
        '  2. For each scenario: call create_request then set_request_script with the appropriate assertion.\n' +
        '  3. If task.hasMore is true, call generate_scenarios again with task.nextOffset.\n' +
        '  4. Do NOT ask for confirmation — generate all scenarios autonomously.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Optional: restrict to a single request name. Omit to process all requests.' },
          folder: { type: 'string', description: 'Optional: restrict to requests inside this folder path.' },
          offset: { type: 'number', description: 'Zero-based page offset (default: 0).' },
          limit: { type: 'number', description: 'Requests per page (default: 5, max: 10).' },
        },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },

    // heal_assertions — agentic self-healing based on last run
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.healAssertions}`,
      description:
        'Read-only assertion repair assistant. Returns the current test script, available run evidence, and optionally a validated draft; it never changes the collection. ' +
        'Drafts prefer the configured AI provider and fall back to deterministic assertions derived from a recorded 2xx response when no provider is configured. ' +
        'Show the proposed script diff and evidence to the user, then wait for explicit user approval before calling set_request_script. ' +
        'Use after an API change causes test failures: run the request, then call heal_assertions.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name, slug, or id.' },
          runId: { type: 'string', description: 'Optional runId from a recent run_* call to use its response data.' },
          draft: {
            type: 'boolean',
            description:
              'Optional: when true, include a validated, approval-bound repair proposal. Uses the configured AI provider when present; without one, a deterministic draft can be generated from a recorded successful (2xx) response. Error responses are reported as not deterministically repairable. After showing the diff and receiving explicit user approval, apply it with apply_assertion_repair.',
          },
        },
        required: ['collection', 'request'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.applyAssertionRepair}`,
      description:
        'Apply a previously previewed assertion repair after the user explicitly approves its exact proposal ID and hash in the MCP host confirmation prompt. ' +
        'Rejects stale scripts and altered previews. Verification runs only GET, HEAD, or OPTIONS requests, and only when an explicit environment is supplied; other cases are reported as inconclusive.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name, slug, or id from the preview.' },
          proposalId: { type: 'string', description: 'proposalId returned by heal_assertions.' },
          proposalHash: { type: 'string', description: 'Exact proposalHash returned by heal_assertions.' },
          approved: { type: 'boolean', description: 'Must be true only after the user approves this exact preview.' },
          environment: { type: 'string', description: 'Explicit environment for safe-method verification. Omit to apply after approval without making a network request; verification is then inconclusive.' },
        },
        required: ['collection', 'request', 'proposalId', 'proposalHash', 'approved'],
      },
      annotations: { idempotentHint: false, openWorldHint: true },
    },

    {
      name: `${prefix}${GENERIC_TOOL_NAMES.suggestStructuralImprovements}`,
      description: 'Suggest structural collection improvements (rename/duplicate/merge/move/reorder/remove) and register a previewable proposal (C-04).',
      inputSchema: {
        type: 'object',
        properties: { collection: collectionEnum(true) },
        required: ['collection'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.applyStructuralImprovements}`,
      description: 'Apply structural improvements to a collection; supports dryRun preview and an optional registry proposalId/proposalHash (C-04).',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          improvements: { type: 'array', description: 'Array of structural improvement objects.' },
          proposalId: { type: 'string', description: 'Optional proposal id from suggest_structural_improvements.' },
          proposalHash: { type: 'string', description: 'Optional exact proposal hash approval.' },
        },
        required: ['collection', 'improvements'],
      },
      annotations: { idempotentHint: false },
    },
    // generate_iteration_data — agentic test data generation
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.generateIterationData}`,
      description:
        'AGENTIC TOOL — Generate a set of varied test data rows for parameterized/iteration runs of a request.\n\n' +
        'This tool returns request details AND a structured task. You MUST:\n' +
        '  1. Inspect the request body schema, URL parameters, and headers.\n' +
        '  2. Generate task.iterations rows covering: valid happy-path, boundary values, invalid inputs, and edge cases.\n' +
        '  3. Return the rows as a JSON array under the key "iterationData" — each row is an object ' +
        '     whose keys match the {{variable}} placeholders in the request.\n' +
        '  4. Respond with the JSON array directly so the user can pass it to run_collection or the CLI --variables flag.\n\n' +
        'Example: for POST /users with body {"name":"{{name}}","email":"{{email}}"} and iterations=4, ' +
        'generate 4 rows: valid user, duplicate email, missing name, email with invalid format.',
      inputSchema: {
        type: 'object',
        properties: {
          collection: collectionEnum(true),
          request: { type: 'string', description: 'Request name, slug, or id.' },
          iterations: { type: 'number', description: 'Number of test data rows to generate (default: 5, max: 50).' },
        },
        required: ['collection', 'request'],
      },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.listDocumentation}`,
      description:
        'List available HTTP Forge documentation topics. Returns topic names, titles, and one-line summaries. ' +
        'Call this first to discover what documentation exists, then use get_documentation to read a specific topic.\n\n' +
        'Topics include: scripts-assertions, postman-compatibility, environments-variables, collections-requests, ' +
        'test-suites, template-syntax, mcp-server, custom-modules, troubleshooting, getting-started, configuration.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
    },
    {
      name: `${prefix}${GENERIC_TOOL_NAMES.getDocumentation}`,
      description:
        'Fetch the full content of an HTTP Forge documentation topic by name. ' +
        'Use list_documentation first to discover available topics.\n\n' +
        'Example: get_documentation(topic: "scripts-assertions") returns the full scripts & assertions guide ' +
        'including the pm.test/expect chain API reference, assertion patterns, and data-driven testing.\n\n' +
        'Available topics: scripts-assertions, postman-compatibility, postman-compatibility-matrix, ' +
        'environments-variables, collections-requests, test-suites, template-syntax, mcp-server, ' +
        'custom-modules, troubleshooting, getting-started, configuration.',
      inputSchema: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'Documentation topic name (from list_documentation). E.g. "scripts-assertions", "postman-compatibility", "environments-variables".' },
        },
        required: ['topic'],
      },
      annotations: { readOnlyHint: true, idempotentHint: true },
    },
  ];
}
