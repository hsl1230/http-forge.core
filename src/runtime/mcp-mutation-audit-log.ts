/** Append-only audit sink for preview-bound MCP mutations (metadata only). */

import * as fs from 'fs/promises';
import * as path from 'path';
import type { IMcpMutationAuditLog, McpMutationAuditEvent } from './mcp-handlers/types';

export class FileMcpMutationAuditLog implements IMcpMutationAuditLog {
  private readonly filePath: string;

  constructor(workspaceFolder: string) {
    this.filePath = path.join(workspaceFolder, '.http-forge', 'audit', 'mutations.jsonl');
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
      recordedAt: Date.now(),
    };
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    await fs.appendFile(this.filePath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
  }
}
