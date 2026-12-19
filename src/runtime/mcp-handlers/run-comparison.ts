import { comparePersistedRuns } from '../../infrastructure/analysis/run-comparison';
import { resolveRunBaseline } from '../../infrastructure/analysis/run-history';
import { GENERIC_TOOL_NAMES } from '../mcp-tool-names';
import { createMcpResultEnvelope } from '../mcp-result-envelope';
import { badRequest, resolveSuiteByLabel } from './helpers';
import type { McpToolHandler } from './types';

export const runComparisonHandlers: McpToolHandler[] = [{
  toolNames: [GENERIC_TOOL_NAMES.compareRuns],
  async handle({ args, services }) {
    const explicitBaselineId = typeof args.baselineRunId === 'string' ? args.baselineRunId.trim() : '';
    const currentRunId = typeof args.currentRunId === 'string' ? args.currentRunId.trim() : '';
    if (!currentRunId) throw badRequest('"currentRunId" is required');
    const suite = await resolveSuiteByLabel(args.suite, services);
    const baseline = await resolveRunBaseline(services.resultStorage, {
      suiteId: suite.id,
      currentRunId,
      baselineRunId: explicitBaselineId || undefined,
    });
    if (baseline.status !== 'found' || !baseline.baselineRunId) {
      return createMcpResultEnvelope({
        summary: `Cannot compare runs: baseline is ${baseline.status}.`,
        data: { suite: { id: suite.id, name: suite.name }, currentRunId, baseline },
        warnings: [baseline.reason ?? `Baseline is ${baseline.status}.`],
      });
    }
    const baselineRunId = baseline.baselineRunId;
    const comparison = await comparePersistedRuns(services.resultStorage, {
      suiteId: suite.id,
      baselineRunId,
      currentRunId,
      offset: typeof args.offset === 'number' ? args.offset : undefined,
      limit: typeof args.limit === 'number' ? args.limit : undefined,
    });
    const { truncated, page } = comparison;
    return createMcpResultEnvelope({
      summary: `Compared ${comparison.outcomes.changed} request result(s) across two runs.`,
      data: { ...comparison, baseline },
      truncated,
      nextActions: truncated ? [{
        tool: GENERIC_TOOL_NAMES.compareRuns,
        args: {
          suite: suite.id,
          baselineRunId,
          currentRunId,
          offset: page.offset + page.shown,
          limit: typeof args.limit === 'number' ? Math.min(50, Math.max(1, Math.floor(args.limit))) : 50,
        },
        why: 'Fetch the next page of request differences.',
      }] : [],
    });
  },
}];
