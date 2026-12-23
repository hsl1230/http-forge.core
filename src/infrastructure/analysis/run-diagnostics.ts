/**
 * Deterministic failure classifier shared by MCP and other run consumers.
 */
export type RunFailureCategory =
  | 'environment'
  | 'transport'
  | 'auth'
  | 'contract'
  | 'assertion'
  | 'server'
  | 'transient'
  | 'unknown';

export type RunFailureConfidence = 'high' | 'medium' | 'low';

export interface RunFailureEvidenceReference {
  /** Stable field path within the persisted/execution result; contains no field value. */
  path: string;
  /** Zero-based assertion index when `path` points to an assertion. */
  assertionIndex?: number;
}

export interface RunFailureClassification {
  requestId: string;
  requestName: string;
  iteration: number;
  category: RunFailureCategory;
  confidence: RunFailureConfidence;
  /** Stable machine-readable reason code. */
  reasonCode: string;
  /** References only; raw URLs, headers, errors and response values are not returned. */
  evidence: RunFailureEvidenceReference[];
}

export interface RunDiagnosticAssertion {
  name: string;
  passed: boolean;
  message?: string | null;
  status?: string;
}

/** Narrow structural input accepted from in-memory and persisted run results. */
export interface RunDiagnosticResult {
  requestId: string;
  passed: boolean;
  name: string;
  iteration?: number;
  error?: string | null;
  status?: number;
  response?: { status?: number; body?: unknown; headers?: Record<string, string | string[]> };
  duration?: number;
  url?: string;
  request?: {
    url?: string;
    headers?: Record<string, string>;
    body?: { type?: string; format?: string; content?: unknown } | string | null;
  };
  executedRequest?: {
    url?: string;
    headers?: Record<string, string>;
    body?: unknown;
  };
  assertions?: RunDiagnosticAssertion[];
}

interface NormalizedRequestResult {
  requestId: string;
  requestName: string;
  iteration: number;
  passed: boolean;
  error?: string;
  status?: number;
  duration?: number;
  url: string;
  headers: Record<string, string>;
  body: unknown;
  assertions: RunDiagnosticAssertion[];
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 425, 429, 502, 503, 504]);
const TRANSIENT_ERROR_PATTERN = /\b(?:econnreset|econnrefused|etimedout|timeout|timed out|socket hang up|temporar(?:y|ily) unavailable)\b/i;
const ENVIRONMENT_ERROR_PATTERN = /\b(?:unresolved variable|variable .{0,80} not defined|missing environment variable|could not resolve host|name or service not known)\b/i;
const CONTRACT_ASSERTION_PATTERN = /\b(?:schema|contract|response shape|json.?schema)\b/i;
const UNRESOLVED_VARIABLE_PATTERN = /\{\{[^{}]+\}\}/;

function normalizeResult(result: RunDiagnosticResult): NormalizedRequestResult {
  if (result.executedRequest) {
    return {
      requestId: result.requestId,
      requestName: result.name,
      iteration: result.iteration ?? 1,
      passed: result.passed,
      error: result.error ?? undefined,
      status: result.status ?? result.response?.status,
      duration: result.duration,
      url: result.executedRequest.url ?? '',
      headers: result.executedRequest.headers ?? {},
      body: result.executedRequest.body,
      assertions: result.assertions ?? [],
    };
  }

  const requestBody = result.request?.body;
  const body = requestBody && typeof requestBody === 'object' && 'content' in requestBody
    ? requestBody.content
    : requestBody;
  return {
    requestId: result.requestId,
    requestName: result.name,
    iteration: result.iteration ?? 1,
    passed: result.passed,
    error: result.error ?? undefined,
    status: result.status ?? result.response?.status,
    duration: result.duration,
    url: result.request?.url ?? result.url ?? '',
    headers: result.request?.headers ?? {},
    body,
    assertions: result.assertions ?? [],
  };
}

function containsUnresolvedVariable(value: unknown): boolean {
  if (typeof value === 'string') return UNRESOLVED_VARIABLE_PATTERN.test(value);
  if (Array.isArray(value)) return value.some(containsUnresolvedVariable);
  if (value && typeof value === 'object') {
    return Object.values(value as Record<string, unknown>).some(containsUnresolvedVariable);
  }
  return false;
}

function evidence(...paths: string[]): RunFailureEvidenceReference[] {
  return paths.map((path) => ({ path }));
}

function createClassification(
  result: NormalizedRequestResult,
  category: RunFailureCategory,
  confidence: RunFailureConfidence,
  reasonCode: string,
  references: RunFailureEvidenceReference[],
): RunFailureClassification {
  return {
    requestId: result.requestId,
    requestName: result.requestName,
    iteration: result.iteration,
    category,
    confidence,
    reasonCode,
    evidence: references,
  };
}

/**
 * Classify one request result using deterministic signals only.
 * Ambiguous client errors and unexpected result shapes remain `unknown` rather
 * than being attributed to a likely cause without evidence.
 */
export function classifyRequestFailure(input: RunDiagnosticResult): RunFailureClassification | undefined {
  const result = normalizeResult(input);
  const failedAssertions = result.assertions
    .map((assertion, index) => ({ assertion, index }))
    .filter(({ assertion }) => assertion.status === 'failed' || (!assertion.status && !assertion.passed));
  const failedAssertionRefs = failedAssertions.map(({ index }) => ({
    path: `assertions[${index}]`,
    assertionIndex: index,
  }));
  const unresolvedRequestReferences: string[] = [];
  if (containsUnresolvedVariable(result.url)) unresolvedRequestReferences.push('request.url');
  if (Object.values(result.headers).some(containsUnresolvedVariable)) unresolvedRequestReferences.push('request.headers');
  if (containsUnresolvedVariable(result.body)) unresolvedRequestReferences.push('request.body');
  const unresolvedRequestData = unresolvedRequestReferences.length > 0;
  const status = result.status;
  const hasHttpFailure = status !== undefined && status >= 400;
  const hasFailure = !result.passed || Boolean(result.error) || hasHttpFailure || failedAssertions.length > 0;

  if (!hasFailure) return undefined;

  if (unresolvedRequestData || (result.error && ENVIRONMENT_ERROR_PATTERN.test(result.error))) {
    const refs = unresolvedRequestData
      ? evidence(...unresolvedRequestReferences)
      : evidence('error');
    return createClassification(result, 'environment', 'high', 'UNRESOLVED_CONFIGURATION', refs);
  }

  if (status === 401 || status === 403) {
    return createClassification(result, 'auth', 'high', 'HTTP_AUTHORIZATION_FAILURE', evidence('response.status'));
  }

  if ((status !== undefined && TRANSIENT_HTTP_STATUSES.has(status))
    || (result.error && TRANSIENT_ERROR_PATTERN.test(result.error))) {
    const refs = status !== undefined && TRANSIENT_HTTP_STATUSES.has(status)
      ? evidence('response.status')
      : evidence('error');
    return createClassification(result, 'transient', 'medium', 'TRANSIENT_FAILURE_SIGNAL', refs);
  }

  if (status === undefined && result.error) {
    return createClassification(result, 'transport', 'high', 'REQUEST_TRANSPORT_FAILURE', evidence('error'));
  }

  if (status !== undefined && status >= 500) {
    return createClassification(result, 'server', 'high', 'HTTP_SERVER_FAILURE', evidence('response.status'));
  }

  const contractAssertion = failedAssertions.find(({ assertion }) =>
    CONTRACT_ASSERTION_PATTERN.test(`${assertion.name} ${assertion.message ?? ''}`));
  if (contractAssertion) {
    return createClassification(
      result,
      'contract',
      'medium',
      'CONTRACT_ASSERTION_FAILURE',
      [{ path: `assertions[${contractAssertion.index}]`, assertionIndex: contractAssertion.index }],
    );
  }

  if (failedAssertions.length > 0) {
    return createClassification(result, 'assertion', 'high', 'TEST_ASSERTION_FAILURE', failedAssertionRefs);
  }

  const refs = status !== undefined ? evidence('response.status') : result.error ? evidence('error') : [];
  return createClassification(result, 'unknown', 'low', 'INSUFFICIENT_FAILURE_EVIDENCE', refs);
}

/** Classify only failed requests from a run, preserving input order. */
export function classifyRunFailures(results: readonly RunDiagnosticResult[]): RunFailureClassification[] {
  return results.flatMap((result) => {
    const classification = classifyRequestFailure(result);
    return classification ? [classification] : [];
  });
}
