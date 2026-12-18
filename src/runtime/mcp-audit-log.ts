/** Append-only MCP audit sink for metadata that is safe to retain locally. */

import * as fs from 'fs/promises';
import * as path from 'path';
import type { AssertionRepairAuditEvent, IAssertionRepairAuditLog } from './mcp-handlers/types';

export class FileAssertionRepairAuditLog implements IAssertionRepairAuditLog {
  private readonly filePath: string;

  constructor(workspaceFolder: string) {
    this.filePath = path.join(workspaceFolder, '.http-forge', 'audit', 'assertion-repairs.jsonl');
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
      recordedAt: Date.now(),
    };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.appendFile(this.filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}
