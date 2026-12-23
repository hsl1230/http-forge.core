/**
 * Async run polling tool handlers — inspect/cancel in-memory run records.
 */

import { GENERIC_TOOL_NAMES } from '../mcp-tool-schemas';
import { applyMcpBodyTruncation, badRequest } from './helpers';
import type { McpToolHandler } from './types';

export const runStatusHandlers: McpToolHandler[] = [
  {
    toolNames: [GENERIC_TOOL_NAMES.getRunStatus],
    handle({ args, runStore }) {
      const rec = runStore.require(args.runId);
      return {
        runId: rec.id,
        status: rec.status,
        suiteName: rec.suiteName,
        progress: rec.progress,
        ...(rec.error ? { error: rec.error } : {}),
      };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.getRunSummary],
    handle({ args, runStore }) {
      const rec = runStore.require(args.runId);
      if (rec.status === 'running') {
        return {
          runId: rec.id,
          status: 'running',
          progress: rec.progress,
          nextActions: [{ tool: GENERIC_TOOL_NAMES.getRunStatus, args: { runId: rec.id }, why: 'Poll until the run completes.' }],
        };
      }
      const hasFailed = (rec.summary.failed ?? 0) > 0 || rec.summary.allPassed === false;
      const noAssertExamples = rec.noAssertionExamples ?? [];
      const noAssertCount = noAssertExamples.length;
      const totalRequests = rec.summary.total;
      const noAssertSuggestion =
        noAssertCount > 0
          ? noAssertCount / (totalRequests || 1) > 0.5
            ? `${noAssertCount}/${totalRequests} requests have no pm.test() assertions. ` +
              `Invoke the "review-collection" prompt (collection="${rec.suiteName}") for a full coverage analysis.`
            : `${noAssertCount} request(s) have no pm.test() assertions ` +
              `(e.g. ${noAssertExamples.slice(0, 3).map((n) => `"${n}"`).join(', ')}). ` +
              `Invoke the "suggest-assertions" prompt (collection="${rec.suiteName}") to add test coverage.`
          : null;
      return {
        runId: rec.id,
        status: rec.status,
        suiteName: rec.suiteName,
        summary: rec.summary,
        ...(rec.reportPath ? { report: { uri: `file://${rec.reportPath}` } } : {}),
        ...(hasFailed ? { failedRequests: (applyMcpBodyTruncation({ failedRequests: rec.failedRequests }, []) as Record<string, unknown>).failedRequests } : {}),
        ...(hasFailed ? {
          nextActions: [{
            tool: GENERIC_TOOL_NAMES.diagnoseRun,
            args: { runId: rec.id, offset: 0, limit: 50 },
            why: 'Get deterministic failure classifications and bounded evidence.',
          }],
        } : {}),
        ...(hasFailed ? {
          _nextStep:
            `${rec.summary.failed} request(s) failed. Use diagnose_run for bounded classifications ` +
            `and evidence, then offer relevant fixes and assertion suggestions.`,
        } : {}),
        ...(noAssertSuggestion ? { _suggestions: [noAssertSuggestion] } : {}),
      };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.getFailedRequests],
    handle({ args, runStore }) {
      const rec = runStore.require(args.runId);
      if (rec.status === 'running') {
        return {
          runId: rec.id,
          status: 'running',
          progress: rec.progress,
          failedSoFar: rec.failedRequests.length,
          nextActions: [{ tool: GENERIC_TOOL_NAMES.getRunStatus, args: { runId: rec.id }, why: 'Poll until the run completes.' }],
        };
      }
      const offset = typeof args.offset === 'number' ? Math.max(0, args.offset) : 0;
      const limit =
        typeof args.limit === 'number' ? Math.min(100, Math.max(1, args.limit)) : 20;
      const failedRequests = rec.failedRequests.slice(offset, offset + limit);
      const hasMore = offset + failedRequests.length < rec.failedRequests.length;
      return {
        runId: rec.id,
        status: rec.status,
        totalFailed: rec.failedRequests.length,
        offset,
        limit,
        failedRequests,
        ...(hasMore ? {
          nextActions: [{
            tool: GENERIC_TOOL_NAMES.getFailedRequests,
            args: { runId: rec.id, offset: offset + failedRequests.length, limit },
            why: 'Fetch the next page of failed requests.',
          }],
        } : rec.failedRequests.length > 0 ? {
          nextActions: [{
            tool: GENERIC_TOOL_NAMES.diagnoseRun,
            args: { runId: rec.id, offset: 0, limit: 50 },
            why: 'Classify the run failures and inspect their bounded evidence.',
          }],
        } : {}),
      };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.getRequestResult],
    handle({ args, runStore }) {
      const rec = runStore.require(args.runId);
      const requestName = args.request;
      if (typeof requestName !== 'string' || !requestName) {
        throw badRequest('"request" is required');
      }
      const iteration =
        typeof args.iteration === 'number' ? args.iteration : 1;
      const result = (rec.allResults as Array<{ name: string; iteration: number }>).find(
        (r) =>
          r.iteration === iteration &&
          (r.name === requestName ||
            r.name.toLowerCase() === requestName.toLowerCase())
      );
      if (!result) {
        if (rec.status === 'running') {
          return {
            runId: rec.id,
            status: 'running',
            message: `Request "${requestName}" has not completed yet.`,
          };
        }
        throw new Error(
          `Request "${requestName}" (iteration ${iteration}) not found in run "${rec.id}".`
        );
      }
      return { runId: rec.id, ...result };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.cancelRun],
    handle({ args, runStore }) {
      const rec = runStore.require(args.runId);
      if (rec.status !== 'running') {
        return {
          runId: rec.id,
          status: rec.status,
          cancelled: false,
          message: `Run is already "${rec.status}" — nothing to cancel.`,
        };
      }
      const wasCancelled = runStore.cancel(String(args.runId));
      return {
        runId: rec.id,
        status: 'cancelled',
        cancelled: wasCancelled,
        progress: rec.progress,
        message: 'Cancellation requested. The currently-executing request will finish; remaining requests will be skipped.',
      };
    },
  },
];
