/** Deterministic, bounded diagnosis for failures retained by an async MCP run. */

import { classifyRunFailures, type RunDiagnosticResult, type RunFailureClassification } from '../../infrastructure/analysis/run-diagnostics';
import { createRunDiagnosisNarrative } from '../../infrastructure/analysis/run-diagnosis-narrative';
import {
  buildRunFailureEvidencePage,
  type RunFailureEvidenceInput,
} from '../../infrastructure/analysis/run-evidence';
import { GENERIC_TOOL_NAMES } from '../mcp-tool-names';
import { createMcpResultEnvelope } from '../mcp-result-envelope';
import type { McpToolHandler } from './types';

const MAX_DIAGNOSED_FAILURES = 50;

function clipOutputText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

interface RunFailureRecord extends RunFailureEvidenceInput {
  error?: string;
}

const NEXT_ACTION: Record<RunFailureClassification['category'], string> = {
  environment: 'Check environment selection and resolve the referenced request variables.',
  transport: 'Check the target host, port, TLS configuration, and network reachability.',
  auth: 'Check the credential source, token scope, and authorization policy.',
  contract: 'Compare the response with the API contract and update the request or contract as appropriate.',
  assertion: 'Inspect the failed test expectations against the intended API behavior.',
  server: 'Inspect the service logs and server-side error path for this response.',
  transient: 'Retry with backoff and check service or gateway availability.',
  unknown: 'Inspect the referenced failure fields and gather more evidence before changing the request.',
};

function toFailureRecord(value: object): RunFailureRecord | undefined {
  const result = value as Record<string, unknown>;
  if (typeof result.requestId !== 'string' || typeof result.name !== 'string') return undefined;
  const toHeaderRecord = (headers: unknown): Record<string, unknown> | undefined =>
    headers && typeof headers === 'object' && !Array.isArray(headers)
      ? headers as Record<string, unknown>
      : undefined;
  const failedTests = Array.isArray(result.failedTests) ? result.failedTests : [];
  return {
    requestId: result.requestId,
    name: result.name,
    iteration: typeof result.iteration === 'number' ? result.iteration : 1,
    method: typeof result.method === 'string' ? result.method : undefined,
    url: typeof result.url === 'string' ? result.url : undefined,
    requestHeaders: toHeaderRecord(result.requestHeaders),
    requestBody: result.requestBody,
    status: typeof result.status === 'number' ? result.status : undefined,
    duration: typeof result.duration === 'string' || typeof result.duration === 'number'
      ? result.duration
      : undefined,
    headers: toHeaderRecord(result.headers),
    body: result.body,
    error: typeof result.error === 'string' ? result.error : undefined,
    failedTests: failedTests.flatMap((test) => {
      if (!test || typeof test !== 'object') return [];
      const assertion = test as Record<string, unknown>;
      return typeof assertion.name === 'string' ? [{ name: assertion.name }] : [];
    }),
  };
}

function toDiagnosticInput(result: RunFailureRecord): RunDiagnosticResult {
  const failedTests = result.failedTests ?? [];
  return {
    requestId: result.requestId,
    name: result.name,
    iteration: result.iteration,
    passed: false,
    status: result.status,
    error: result.error,
    executedRequest: {
      url: result.url,
      headers: Object.fromEntries(Object.entries(result.requestHeaders ?? {}).map(([key, value]) => [key, String(value)])),
      body: result.requestBody,
    },
    assertions: failedTests.map((assertion) => ({
      name: clipOutputText(assertion.name ?? 'Failed assertion', 160),
      passed: false,
    })),
  };
}

function confidenceRank(confidence: RunFailureClassification['confidence']): number {
  return confidence === 'high' ? 3 : confidence === 'medium' ? 2 : 1;
}

function buildFailureClusters(
  classifications: RunFailureClassification[],
  evidenceIdByRequest: Map<string, string>,
) {
  const groups = new Map<string, RunFailureClassification[]>();
  for (const classification of classifications) {
    const key = `${classification.category}\u0000${classification.reasonCode}`;
    const group = groups.get(key) ?? [];
    group.push(classification);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((members) => {
      const first = members[0];
      const affectedRequests = members.map((member) => ({
        requestId: clipOutputText(member.requestId, 128),
        requestName: clipOutputText(member.requestName, 160),
        iteration: member.iteration,
        evidenceIds: [evidenceIdByRequest.get(`${member.requestId}\u0000${member.iteration}`)]
          .filter((id): id is string => Boolean(id)),
      }));
      const evidenceIds = [...new Set(affectedRequests.flatMap((request) => request.evidenceIds))];
      const confidence = members.reduce((lowest, member) =>
        confidenceRank(member.confidence) < confidenceRank(lowest) ? member.confidence : lowest,
      first.confidence);
      return {
        category: first.category,
        confidence,
        reasonCode: first.reasonCode,
        failureCount: members.length,
        affectedRequests,
        evidenceIds,
        nextAction: NEXT_ACTION[first.category],
      };
    })
    .sort((left, right) =>
      right.failureCount - left.failureCount
      || left.category.localeCompare(right.category)
      || left.reasonCode.localeCompare(right.reasonCode),
    );
}

export const runDiagnosisHandlers: McpToolHandler[] = [{
  toolNames: [GENERIC_TOOL_NAMES.diagnoseRun],
  async handle({ args, runStore, services }) {
    const record = runStore.require(args.runId);
    if (record.status === 'running') {
      return createMcpResultEnvelope({
        status: 'running',
        summary: 'The run is still in progress.',
        data: { runId: record.id, runStatus: record.status, progress: record.progress },
        nextActions: [{
          tool: GENERIC_TOOL_NAMES.getRunStatus,
          args: { runId: record.id },
          why: 'Check whether the run has completed before diagnosing its failures.',
        }],
      });
    }

    const failures = record.failedRequests
      .slice(0, MAX_DIAGNOSED_FAILURES)
      .flatMap((failure) => failure && typeof failure === 'object' ? [toFailureRecord(failure as object)] : [])
      .filter((failure): failure is RunFailureRecord => failure !== undefined);
    const classifications = classifyRunFailures(failures.map(toDiagnosticInput));
    const evidencePage = buildRunFailureEvidencePage(failures, MAX_DIAGNOSED_FAILURES);
    const evidenceIdByRequest = new Map(evidencePage.evidence.map((item) => [
      `${item.requestId}\u0000${item.iteration}`,
      item.evidenceId,
    ]));
    const clusters = buildFailureClusters(classifications, evidenceIdByRequest);
    let aiNarrative: Record<string, unknown> | undefined;
    const warnings = record.status === 'failed' ? ['The async run did not complete successfully.'] : [];
    if (args.includeNarrative === true) {
      if (clusters.length === 0) {
        aiNarrative = { status: 'not_needed', summary: 'There are no diagnosed failures to summarize.', recommendations: [] };
      } else if (!services.aiProvider) {
        aiNarrative = { status: 'unavailable', reason: 'No AI provider is configured for this MCP host.' };
        warnings.push('AI narrative was requested but no AI provider is configured.');
      } else {
        const narrative = await createRunDiagnosisNarrative(services.aiProvider, clusters);
        if (narrative) {
          aiNarrative = { status: 'generated', ...narrative };
          warnings.push('AI narrative is an unverified summary; deterministic classifications remain authoritative.');
        } else {
          aiNarrative = { status: 'unavailable', reason: 'The configured provider did not return a valid narrative.' };
          warnings.push('AI narrative could not be generated; deterministic diagnosis is unchanged.');
        }
      }
    }

    const truncated = evidencePage.shown < record.failedRequests.length || evidencePage.truncated;
    return createMcpResultEnvelope({
      summary: `Diagnosis completed for ${classifications.length} failed request(s).`,
      data: {
        runId: record.id,
        runStatus: record.status,
        runSummary: record.summary,
        diagnosed: classifications.length,
        clusterCount: clusters.length,
        clusters,
        ...(aiNarrative ? { aiNarrative } : {}),
        evidence: evidencePage.evidence,
        evidencePage: {
          shown: evidencePage.shown,
          total: record.failedRequests.length,
          truncated,
        },
        diagnoses: classifications.map((classification) => ({
          ...classification,
          requestId: clipOutputText(classification.requestId, 128),
          requestName: clipOutputText(classification.requestName, 160),
          evidenceIds: [evidenceIdByRequest.get(
            `${classification.requestId}\u0000${classification.iteration}`,
          )].filter((id): id is string => Boolean(id)),
          nextAction: NEXT_ACTION[classification.category],
        })),
      },
      warnings,
      truncated,
      nextActions: truncated ? [{
        tool: GENERIC_TOOL_NAMES.getFailedRequests,
        args: { runId: record.id, offset: evidencePage.shown, limit: MAX_DIAGNOSED_FAILURES },
        why: 'Fetch the remaining failed requests because this diagnosis page was truncated.',
      }] : [],
    });
  },
}];
