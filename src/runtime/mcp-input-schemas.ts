/**
 * Shared MCP tool input schemas.
 */

export const REQUEST_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    environment: {
      type: 'string',
      description: 'Environment name to use (defaults to the currently selected environment)'
    },
    variables: {
      type: 'object',
      description: 'Extra variables to inject — merged with environment variables, {{name}} syntax',
      additionalProperties: { type: 'string' }
    },
    headers: {
      type: 'object',
      description: 'Override or add request headers',
      additionalProperties: { type: 'string' }
    },
    query: {
      type: 'object',
      description: 'Override query parameters',
      additionalProperties: { type: 'string' }
    },
    body: {
      type: 'string',
      description: 'Replace the request body (JSON string). Omit to use the saved body.'
    },
    async: {
      type: 'boolean',
      description: 'When true, start execution in the background and return a runId.'
    },
    waitMs: {
      type: 'integer', minimum: 0, maximum: 10000,
      description: 'Wait up to this many milliseconds for completion (server cap: 10000). On timeout, return a pollable runId.'
    },
    include: {
      type: 'array',
      items: { type: 'string', enum: ['headers', 'cookies', 'tests', 'consoleOutput', 'report', 'fullBody'] },
      description: 'Extra fields to include in the response (default: status, ok, body, allPassed). Use fullBody to disable the 4KB body truncation.'
    }
  }
} as const;

export const COLLECTION_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    environment: { type: 'string', description: 'Environment name to use' },
    variables: {
      type: 'object',
      description: 'Extra variables injected into every request',
      additionalProperties: { type: 'string' }
    },
    iterations: { type: 'number', description: 'Number of iterations (default: 1)' },
    concurrency: { type: 'number', description: 'Number of parallel virtual users (1–50, default: 1). Each VU runs the full request sequence independently, preserving inter-request dependencies.' },
    stopOnError: { type: 'boolean', description: 'Stop on first failure' },
    delay: { type: 'number', description: 'Delay between requests in ms' },
    include: {
      type: 'array',
      items: { type: 'string', enum: ['perRequest', 'failedOnly', 'consoleOutput', 'report'] },
      description: 'Result detail level'
    },
    async: {
      type: 'boolean',
      description: 'When true, start the run in the background and return a runId immediately. Use get_run_status / get_failed_requests to poll results. Recommended for folders with many requests.'
    },
    waitMs: {
      type: 'integer', minimum: 0, maximum: 10000,
      description: 'Wait up to this many milliseconds for completion (server cap: 10000). On timeout, return a pollable runId.'
    },
  }
} as const;

export const FOLDER_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    environment: { type: 'string', description: 'Environment name to use' },
    variables: {
      type: 'object',
      description: 'Extra variables injected into every request',
      additionalProperties: { type: 'string' }
    },
    iterations: { type: 'number', description: 'Number of iterations (default: 1)' },
    concurrency: { type: 'number', description: 'Number of parallel virtual users (1–50, default: 1). Each VU runs the full request sequence independently.' },
    stopOnError: { type: 'boolean', description: 'Stop on first failure' },
    delay: { type: 'number', description: 'Delay between requests in ms' },
    recursive: { type: 'boolean', description: 'Include requests in nested subfolders (default: true)' },
    include: {
      type: 'array',
      items: { type: 'string', enum: ['perRequest', 'failedOnly', 'consoleOutput', 'report'] },
      description: 'Result detail level'
    },
    async: {
      type: 'boolean',
      description: 'When true, start the run in the background and return a runId immediately. Use get_run_status / get_failed_requests to poll results. Recommended for folders with many requests.'
    },
    waitMs: {
      type: 'integer', minimum: 0, maximum: 10000,
      description: 'Wait up to this many milliseconds for completion (server cap: 10000). On timeout, return a pollable runId.'
    },
  }
} as const;

export const SUITE_INPUT_SCHEMA = {
  type: 'object',
  properties: {
    environment: { type: 'string', description: 'Environment name to use' },
    iterations: { type: 'number', description: 'Number of iterations (overrides suite default)' },
    concurrency: { type: 'number', description: 'Number of parallel virtual users (1–50, default: 1). Each VU runs the full request sequence independently.' },
    stopOnError: { type: 'boolean', description: 'Stop on first failure' },
    delay: { type: 'number', description: 'Delay between requests in ms' },
    variables: {
      type: 'object',
      description: 'Extra variables injected into every request',
      additionalProperties: { type: 'string' }
    },
    async: {
      type: 'boolean',
      description: 'When true, start the run in the background and return a runId immediately. Use get_run_status / get_failed_requests to poll results.'
    },
    waitMs: {
      type: 'integer', minimum: 0, maximum: 10000,
      description: 'Wait up to this many milliseconds for completion (server cap: 10000). On timeout, return a pollable runId.'
    },
    requestFilter: {
      type: 'array',
      items: { type: 'string' },
      description: 'Run only requests whose names match one of these strings (case-insensitive)'
    },
    include: {
      type: 'array',
      items: { type: 'string', enum: ['perRequest', 'failedOnly', 'consoleOutput', 'report'] },
      description: 'Result detail level (default: summary + failedRequests)'
    }
  }
} as const;

// ── Drill-down (generic) tools ───────────────────────────────────────────────
// A small, fixed set of tools whose ARGUMENTS select the target, used when the
// per-request tool list would be too large. The collection/suite are advertised
// as JSON-schema `enum`s so AI agents pick real values instead of guessing.

/** Stable names of the generic drill-down tools (prefix is added separately). */
