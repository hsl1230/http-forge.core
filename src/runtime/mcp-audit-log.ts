/** Append-only MCP audit sink for metadata that is safe to retain locally. */

import * as fs from 'fs/promises';
import * as path from 'path';
import type { AssertionRepairAuditEvent, IAssertionRepairAuditLog } from './mcp-handlers/types';

export interface AuditLogOptions {
  /** Maximum number of JSONL events retained; older entries are dropped first. */
  maxEntries?: number;
}

async function trimAuditFile(filePath: string, maxEntries: number): Promise<void> {
  if (!Number.isFinite(maxEntries) || maxEntries < 1) return;
  try {
    const content = await fs.readFile(filePath, 'utf8');
    const lines = content.trim().split('\n').filter(Boolean);
    if (lines.length <= maxEntries) return;
    await fs.writeFile(filePath, `${lines.slice(-maxEntries).join('\n')}\n`, { encoding: 'utf8', mode: 0o600 });
  } catch {
    // Retention is best-effort; a failed trim must not break the audit append.
  }
}

export class FileAssertionRepairAuditLog implements IAssertionRepairAuditLog {
  private readonly filePath: string;
  private readonly maxEntries: number;

  constructor(workspaceFolder: string, options: AuditLogOptions = {}) {
    this.filePath = path.join(workspaceFolder, '.http-forge', 'audit', 'assertion-repairs.jsonl');
    this.maxEntries = options.maxEntries ?? 5000;
  }

  async append(event: AssertionRepairAuditEvent): Promise<void> {
    // Pick fields explicitly so callers cannot accidentally persist scripts,
    // response content, host error strings, or other unbounded values.
    const record: AssertionRepairAuditEvent & { recordedAt: number } = {
      type: event.type,
      proposalId: event.proposalId,
      proposalHash: event.proposalHash,
      collectionId: event.collectionId,
      requestId: event.requestId,
      ...(event.sourceRunId ? { sourceRunId: event.sourceRunId } : {}),
      ...(event.verificationStatus ? { verificationStatus: event.verificationStatus } : {}),
      ...(event.source ? { source: event.source } : {}),
      ...(event.actor ? { actor: event.actor } : {}),
      ...(event.summary ? { summary: event.summary } : {}),
      recordedAt: Date.now(),
    };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.appendFile(this.filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    await trimAuditFile(this.filePath, this.maxEntries);
  }
}

/** Read retained assertion-repair audit events (local, metadata-only). */
export async function readAssertionRepairAuditLog(workspaceFolder: string): Promise<Array<AssertionRepairAuditEvent & { recordedAt: number }>> {
  const filePath = path.join(workspaceFolder, '.http-forge', 'audit', 'assertion-repairs.jsonl');
  try {
    const content = await fs.readFile(filePath, 'utf8');
    return content.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}
