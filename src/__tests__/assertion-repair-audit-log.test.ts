import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileAssertionRepairAuditLog } from '../runtime/mcp-audit-log';

describe('FileAssertionRepairAuditLog', () => {
  let workspace: string | undefined;

  afterEach(async () => {
    if (workspace) await fs.rm(workspace, { recursive: true, force: true });
    workspace = undefined;
  });

  it('appends lifecycle metadata while omitting unrecognized sensitive fields', async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'http-forge-audit-'));
    const auditLog = new FileAssertionRepairAuditLog(workspace);
    await auditLog.append({
      type: 'proposal_created',
      proposalId: 'proposal-1',
      proposalHash: 'a'.repeat(64),
      collectionId: 'collection-1',
      requestId: 'request-1',
      sourceRunId: 'run-1',
      script: 'secret script must not be persisted',
    } as Parameters<typeof auditLog.append>[0] & { script: string });

    const filePath = path.join(workspace, '.http-forge', 'audit', 'assertion-repairs.jsonl');
    const rows = (await fs.readFile(filePath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'proposal_created',
      proposalId: 'proposal-1',
      proposalHash: 'a'.repeat(64),
      collectionId: 'collection-1',
      requestId: 'request-1',
      sourceRunId: 'run-1',
    });
    expect(rows[0]).not.toHaveProperty('script');
    expect(rows[0]).not.toHaveProperty('proposedScript');
    expect(rows[0].recordedAt).toEqual(expect.any(Number));
  });
});
