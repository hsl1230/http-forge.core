import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { FileMcpMutationAuditLog, readMcpMutationAuditLog } from '../runtime/mcp-mutation-audit-log';
import { FileAssertionRepairAuditLog, readAssertionRepairAuditLog } from '../runtime/mcp-audit-log';

let workspace: string | undefined;
afterEach(async () => {
  if (workspace) await fs.rm(workspace, { recursive: true, force: true });
  workspace = undefined;
});

describe('C-03 audit provenance, retention and query', () => {
  it('records source and retains only the newest configured entries', async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'http-forge-audit-c03-'));
    const log = new FileMcpMutationAuditLog(workspace, { maxEntries: 2 });
    for (let i = 0; i < 3; i++) {
      await log.append({
        type: 'apply', tool: 'update_request', target: `req-${i}`,
        previewHash: String(i).repeat(64), boundToPreview: true,
        source: 'extension', summary: `applied ${i}`,
      });
    }
    const events = await readMcpMutationAuditLog(workspace);
    expect(events).toHaveLength(2);
    expect(events[0].target).toBe('req-1');
    expect(events[1].target).toBe('req-2');
    expect(events[1]).toMatchObject({ source: 'extension', boundToPreview: true });
  });

  it('retains assertion-repair provenance and rejects unknown secret-shaped fields', async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'http-forge-audit-c03-'));
    const log = new FileAssertionRepairAuditLog(workspace, { maxEntries: 1 });
    await log.append({
      type: 'apply_completed', proposalId: 'p1', proposalHash: 'a'.repeat(64),
      collectionId: 'c1', requestId: 'r1', source: 'mcp', actor: 'user',
      summary: 'applied', proposedScript: 'secret' as never,
    });
    await log.append({
      type: 'apply_rejected', proposalId: 'p2', proposalHash: 'b'.repeat(64),
      collectionId: 'c1', requestId: 'r1', source: 'cli',
    });
    const events = await readAssertionRepairAuditLog(workspace);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ proposalId: 'p2', source: 'cli' });
    expect(events[0]).not.toHaveProperty('proposedScript');
  });
});
