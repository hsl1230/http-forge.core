/**
 * Execution tool handlers — delegate run_request / run_folder / run_collection
 * / run_suite to the caller-supplied callbacks, then apply MCP-layer truncation.
 */

import { GENERIC_TOOL_NAMES } from '../mcp-tool-schemas';
import { withMcpResultEnvelope } from '../mcp-result-envelope';
import {
  applyMcpBodyTruncation,
  badRequest,
  completedMcpRunResult,
  enumerateFolders,
  flattenRequests,
  MCP_MAX_WAIT_MS,
  normalizeFolderInput,
  resolveCollectionByLabel,
  resolveSuiteByLabel,
  waitForMcpRun,
} from './helpers';
import type { McpToolHandler, McpToolContext } from './types';

function parseWaitMs(args: Record<string, unknown>): number | undefined {
  if (args.waitMs === undefined) return undefined;
  if (typeof args.waitMs !== 'number' || !Number.isFinite(args.waitMs) || args.waitMs < 0) {
    throw badRequest('"waitMs" must be a non-negative number');
  }
  return Math.min(MCP_MAX_WAIT_MS, Math.floor(args.waitMs));
}

/** Add the shared envelope to a completed run_request result. */
function wrapRunRequestResult(result: unknown, requestName: string): unknown {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return result;
  const record = result as Record<string, unknown>;
  const pending = record.status === 'running' && typeof record.runId === 'string';
  return withMcpResultEnvelope(record, {
    status: pending ? 'running' : 'success',
    summary: pending
      ? `Request "${requestName}" is still running.`
      : `Request "${requestName}" finished execution.`,
    artifacts: [],
    warnings: [],
    truncated: record.truncated === true,
    nextActions: [],
  });
}

async function executeWithOptionalWait(
  ctx: McpToolContext,
  execute: (args: Record<string, unknown>) => Promise<unknown>,
): Promise<unknown> {
  const waitMs = parseWaitMs(ctx.args);
  if (waitMs === undefined) return execute(ctx.args);
  const initial = await execute({ ...ctx.args, async: true });
  if (!initial || typeof initial !== 'object' || typeof (initial as { runId?: unknown }).runId !== 'string') {
    return initial;
  }
  const runId = (initial as { runId: string }).runId;
  try {
    ctx.runStore.require(runId);
  } catch {
    return initial;
  }
  const record = await waitForMcpRun(ctx.runStore, runId, waitMs);
  return completedMcpRunResult(record, waitMs);
}

export const executionHandlers: McpToolHandler[] = [
  {
    toolNames: [GENERIC_TOOL_NAMES.runRequest],
    handle(ctx) {
      const { args, collections, callbacks } = ctx;
      const col = resolveCollectionByLabel(args.collection, collections);
      const flat = flattenRequests(col);
      const requestIdArg =
        typeof args.requestId === 'string' ? args.requestId.trim() : undefined;
      const requestArg = args.request;
      let match: (typeof flat)[0] | undefined;
      if (requestIdArg) {
        match = flat.find((r) => r.request.id === requestIdArg);
        if (!match) {
          throw badRequest(
            `request with id "${requestIdArg}" not found in collection "${col.name}"`
          );
        }
      } else {
        if (typeof requestArg !== 'string' || !requestArg.trim()) {
          throw badRequest('the "request" or "requestId" argument is required');
        }
        match =
          flat.find((r) => r.request.name === requestArg) ??
          flat.find(
            (r) =>
              r.request.name.toLowerCase() ===
              (requestArg as string).toLowerCase()
          );
        if (!match) {
          throw badRequest(
            `request "${requestArg}" not found in collection "${col.name}"`
          );
        }
      }
      const include = Array.isArray(args.include) ? (args.include as string[]) : [];
      return executeWithOptionalWait(ctx, (runArgs) => callbacks.runRequest(col, match!.request.id, runArgs))
        .then((r) => wrapRunRequestResult(applyMcpBodyTruncation(r, include), match!.request.name));
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.runFolder],
    handle(ctx) {
      const { args, collections, callbacks } = ctx;
      const col = resolveCollectionByLabel(args.collection, collections);
      if (typeof args.folder !== 'string' || !args.folder.trim()) {
        throw badRequest('the "folder" argument is required');
      }
      const fq = args.folder.toLowerCase();
      const normalizedInput = normalizeFolderInput(args.folder);
      const normalizedFq = normalizedInput.toLowerCase();
      const folderPaths = enumerateFolders(col).map((f) => f.folderPath);
      const folderPath =
        folderPaths.find((p) => p === normalizedInput) ??
        folderPaths.find((p) => p.toLowerCase() === normalizedFq) ??
        folderPaths.find((p) => p.toLowerCase().includes(normalizedFq)) ??
        folderPaths.find((p) =>
          p.split('/').some((seg) => seg.toLowerCase().includes(normalizedFq))
        );
      if (!folderPath) {
        const hint = folderPaths.map((p) => `"${p}"`).join(', ');
        throw badRequest(
          `folder "${args.folder}" not found in collection "${col.name}". ` +
          `Available folders: ${hint || '(none)'}. Call list_folders to see all.`
        );
      }
      const folderInclude = Array.isArray(args.include) ? (args.include as string[]) : [];
      return executeWithOptionalWait(ctx, (runArgs) => callbacks.runFolder(col, folderPath, runArgs))
        .then((r) => applyMcpBodyTruncation(r, folderInclude));
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.runCollection],
    handle(ctx) {
      const { args, collections, callbacks } = ctx;
      const col = resolveCollectionByLabel(args.collection, collections);
      const colInclude = Array.isArray(args.include) ? (args.include as string[]) : [];
      return executeWithOptionalWait(ctx, (runArgs) => callbacks.runCollection(col, runArgs))
        .then((r) => applyMcpBodyTruncation(r, colInclude));
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.runSuite],
    handle(ctx) {
      const { args, services, callbacks } = ctx;
      const suiteArg = args.suite;
      if (typeof suiteArg !== 'string' || !suiteArg.trim()) {
        throw badRequest('the "suite" argument is required');
      }
      return resolveSuiteByLabel(suiteArg, services).then((suite) => {
        const suiteInclude = Array.isArray(args.include) ? (args.include as string[]) : [];
        return executeWithOptionalWait(ctx, (runArgs) => callbacks.runSuite(suite.id, suite.name, runArgs))
          .then((r) => applyMcpBodyTruncation(r, suiteInclude));
      });
    },
  },
];
