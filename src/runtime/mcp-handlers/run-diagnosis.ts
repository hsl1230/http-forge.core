/** Deterministic, bounded diagnosis for failures retained by an async MCP run. */

import { classifyRunFailures, type RunDiagnosticResult } from '../../infrastructure/analysis/run-diagnostics';
import { buildRunFailureClusters, getRunFailureNextAction } from '../../infrastructure/analysis/run-failure-clusters';
import { buildRunCascadeGroups } from '../../infrastructure/analysis/run-cascade';
import { resolveRunBaseline } from '../../infrastructure/analysis/run-history';
import { createRunDiagnosisNarrative } from '../../infrastructure/analysis/run-diagnosis-narrative';
import {
  buildRunFailureEvidencePage,
  type RunFailureEvidenceInput,
} from '../../infrastructure/analysis/run-evidence';
import { GENERIC_TOOL_NAMES } from '../mcp-tool-names';
import { createMcpResultEnvelope } from '../mcp-result-envelope';
import type { McpToolHandler } from './types';

const DEFAULT_DIAGNOSED_FAILURES = 50;
const MAX_DIAGNOSED_FAILURES = 50;

function clipOutputText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

interface RunFailureRecord extends RunFailureEvidenceInput {
  error?: string;
}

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

    const offset = typeof args.offset === 'number' && Number.isFinite(args.offset)
      ? Math.max(0, Math.floor(args.offset))
      : 0;
    const limit = typeof args.limit === 'number' && Number.isFinite(args.limit)
      ? Math.min(MAX_DIAGNOSED_FAILURES, Math.max(1, Math.floor(args.limit)))
      : DEFAULT_DIAGNOSED_FAILURES;
    const page = record.failedRequests.slice(offset, offset + limit);
    const failures = page
      .flatMap((failure) => failure && typeof failure === 'object' ? [toFailureRecord(failure as object)] : [])
      .filter((failure): failure is RunFailureRecord => failure !== undefined);
    const diagnosticInputs = failures.map(toDiagnosticInput);
    const classifications = classifyRunFailures(diagnosticInputs);
    const evidencePage = buildRunFailureEvidencePage(failures, limit);
    const evidenceIdByRequest = new Map(evidencePage.evidence.map((item) => [
      `${item.requestId}\u0000${item.iteration}`,
      item.evidenceId,
    ]));
    const clusters = buildRunFailureClusters(classifications, evidenceIdByRequest);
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

    let cascadeGroups: unknown[] = [];
    try {
      const suites = await services.testSuite?.getAllSuites?.() ?? [];
      const suite = suites.find((s) => s.name === record.suiteName || s.id === record.suiteName);
      if (suite) {
        const evidenceIdByFailure = new Map<string, string[]>();
        for (const classification of classifications) {
          const id = evidenceIdByRequest.get(`${classification.requestId}\u0000${classification.iteration}`);
          evidenceIdByFailure.set(`${classification.requestId}\u0000${classification.iteration}`, id ? [id] : []);
        }
        cascadeGroups = buildRunCascadeGroups({
          results: diagnosticInputs,
          classifications,
          suite,
          collections: services.collection,
          evidenceIdByFailure,
        });
      }
    } catch {
      // Cascade grouping is additive; never fail diagnosis if suite data is unavailable.
    }

    let baseline: unknown;
    if (typeof args.baselineRunId === 'string' && args.baselineRunId.trim()) {
      const requested = args.baselineRunId.trim();
      try {
        const suites = await services.testSuite?.getAllSuites?.() ?? [];
        const suite = suites.find((s) => s.name === record.suiteName || s.id === record.suiteName);
        if (suite) {
          baseline = await resolveRunBaseline(services.resultStorage, { suiteId: suite.id, baselineRunId: requested });
        } else {
          baseline = { status: 'missing', baselineRunId: requested, reason: 'The suite for this run could not be resolved for baseline lookup.' };
        }
      } catch (error) {
        baseline = { status: 'missing', baselineRunId: requested, reason: error instanceof Error ? error.message : String(error) };
      }
    }

    const totalFailures = record.failedRequests.length;
    const nextOffset = offset + page.length;
    const truncated = nextOffset < totalFailures || evidencePage.truncated;
    return createMcpResultEnvelope({
      summary: `Diagnosis completed for ${classifications.length} failed request(s).`,
      data: {
        runId: record.id,
        runStatus: record.status,
        runSummary: record.summary,
        ...(baseline ? { baseline } : {}),
        diagnosed: classifications.length,
        clusterCount: clusters.length,
        clusters,
        cascadeGroups,
        ...(aiNarrative ? { aiNarrative } : {}),
        evidence: evidencePage.evidence,
        evidencePage: {
          offset,
          shown: evidencePage.shown,
          total: totalFailures,
          truncated,
        },
        diagnoses: classifications.map((classification) => ({
          ...classification,
          requestId: clipOutputText(classification.requestId, 128),
          requestName: clipOutputText(classification.requestName, 160),
          evidenceIds: [evidenceIdByRequest.get(
            `${classification.requestId}\u0000${classification.iteration}`,
          )].filter((id): id is string => Boolean(id)),
          nextAction: getRunFailureNextAction(classification.category),
        })),
      },
      warnings,
      truncated,
      artifacts: record.reportPath
        ? [{ type: 'html-report', uri: `file://${record.reportPath}` }]
        : [],
      nextActions: truncated ? [{
        tool: GENERIC_TOOL_NAMES.diagnoseRun,
        args: { runId: record.id, offset: nextOffset, limit },
        why: 'Diagnose the next page of failures because this result is truncated.',
      }] : [],
    });
  },
}];
