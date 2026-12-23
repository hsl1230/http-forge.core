/** D-02/D-03 MCP handlers: baseline resolution and run-history/flaky queries. */

import { listRunHistory, resolveRunBaseline } from '../../infrastructure/analysis/run-history';
import { GENERIC_TOOL_NAMES } from '../mcp-tool-schemas';
import { createMcpResultEnvelope } from '../mcp-result-envelope';
import { resolveSuiteByLabel } from './helpers';
import type { McpToolHandler } from './types';

export const runHistoryHandlers: McpToolHandler[] = [
  {
    toolNames: [GENERIC_TOOL_NAMES.getRunBaseline],
    async handle({ args, services }) {
      const suite = await resolveSuiteByLabel(args.suite, services);
      const baseline = await resolveRunBaseline(services.resultStorage, {
        suiteId: suite.id,
        currentRunId: typeof args.runId === 'string' ? args.runId : undefined,
        baselineRunId: typeof args.baselineRunId === 'string' ? args.baselineRunId : undefined,
      });
      return createMcpResultEnvelope({
        summary: baseline.status === 'found'
          ? `Baseline resolved: ${baseline.baselineRunId}.`
          : `Baseline ${baseline.status}: ${baseline.reason ?? 'no compatible green run.'}`,
        data: { suite: { id: suite.id, name: suite.name }, ...baseline },
        warnings: baseline.status === 'found' ? [] : [baseline.reason ?? `Baseline is ${baseline.status}.`],
      });
    },
  },
  {
    toolNames: [GENERIC_TOOL_NAMES.listRunHistory],
    async handle({ args, services }) {
      const suite = await resolveSuiteByLabel(args.suite, services);
      const history = await listRunHistory(services.resultStorage, {
        suiteId: suite.id,
        limit: typeof args.limit === 'number' ? args.limit : undefined,
        offset: typeof args.offset === 'number' ? args.offset : undefined,
      });
      return createMcpResultEnvelope({
        summary: `Returned ${history.runs.length} of ${history.total} run(s) for "${suite.name}"` +
          (history.flakyRequests.length > 0 ? `; ${history.flakyRequests.length} request(s) show flaky evidence.` : '.'),
        data: { suite: { id: suite.id, name: suite.name }, ...history },
        warnings: history.flakyRequests.map((f) => `${f.requestName}: ${f.reason}`),
      });
    },
  },
];
