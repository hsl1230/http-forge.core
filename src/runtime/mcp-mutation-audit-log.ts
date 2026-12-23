/** Append-only audit sink for preview-bound MCP mutations (metadata only). */

import * as fs from 'fs/promises';
import * as path from 'path';
import type { IMcpMutationAuditLog, McpMutationAuditEvent } from './mcp-handlers/types';
import { type AuditLogOptions } from './mcp-audit-log';

async function trimAuditFile(filePath: string, maxEntries: number): Promise<void> {
  if (!Number.isFinite(maxEntries) || maxEntries < 1) return;
  try {
    const content = await fs.readFile(filePath, 'utf8');
    const lines = content.trim().split('\n').filter(Boolean);
    if (lines.length <= maxEntries) return;
    await fs.writeFile(filePath, `${lines.slice(-maxEntries).join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Best-effort retention; never block the audit append.
  }
}

export class FileMcpMutationAuditLog implements IMcpMutationAuditLog {
  private readonly filePath: string;
  private readonly maxEntries: number;

  constructor(workspaceFolder: string, options: AuditLogOptions = {}) {
    this.filePath = path.join(workspaceFolder, '.http-forge', 'audit', 'mutations.jsonl');
    this.maxEntries = options.maxEntries ?? 5000;
  }

  async append(event: McpMutationAuditEvent): Promise<void> {
    // Pick fields explicitly so scripts, request bodies, environment values or
    // other unbounded content can never be persisted through this sink.
    const record: McpMutationAuditEvent & { recordedAt: number } = {
      type: event.type,
      tool: event.tool,
      ...(event.collectionId ? { collectionId: event.collectionId } : {}),
      ...(event.requestId ? { requestId: event.requestId } : {}),
      ...(event.target ? { target: event.target } : {}),
      ...(event.previewHash ? { previewHash: event.previewHash } : {}),
      ...(event.expectedPreviewHash ? { expectedPreviewHash: event.expectedPreviewHash } : {}),
      ...(typeof event.boundToPreview === 'boolean' ? { boundToPreview: event.boundToPreview } : {}),
      ...(event.reason ? { reason: event.reason } : {}),
      ...(event.source ? { source: event.source } : {}),
      ...(event.actor ? { actor: event.actor } : {}),
      ...(event.summary ? { summary: event.summary } : {}),
      ...(event.runId ? { runId: event.runId } : {}),
      recordedAt: Date.now(),
    };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.appendFile(this.filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    await trimAuditFile(this.filePath, this.maxEntries);
  }
}

/** Read retained mutation audit events (local, metadata-only). */
export async function readMcpMutationAuditLog(workspaceFolder: string): Promise<Array<McpMutationAuditEvent & { recordedAt: number }>> {
  const filePath = path.join(workspaceFolder, '.http-forge', 'audit', 'mutations.jsonl');
  try {
    const content = await fs.readFile(filePath, 'utf8');
    return content.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
