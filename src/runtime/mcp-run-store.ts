/**
 * MCP Async Run Store
 *
 * Shared in-memory store for async run records. Both the embedded core runtime
 * and the VS Code extension MCP server import this class so the record shape
 * and helper operations stay identical and there is only one implementation
 * to maintain.
 */

import { createHash } from 'crypto';
import { McpToolError } from './mcp-errors';

export interface McpRunRecord {
  id: string;
  status: 'running' | 'completed' | 'failed' | 'cancelled';
  suiteName: string;
  startedAt: number;
  completedAt?: number;
  progress: { completed: number; total: number };
  summary: { passed: number; failed: number; total: number; warned?: number; allPassed: boolean };
  failedRequests: object[];
  allResults: object[];
  reportPath: string | null;
  error?: string;
  /** Request names (unique) that ran without any pm.test() assertion */
  noAssertionExamples?: string[];
}

export interface AssertionRepairVerification {
  status: 'verified' | 'unresolved' | 'inconclusive';
  environment?: string;
  responseStatus?: number;
  allPassed?: boolean;
  reason?: string;
  before?: AssertionRepairRunEvidence;
  after?: AssertionRepairRunEvidence;
  recordedAt: number;
}

export interface AssertionRepairRunEvidence {
  status?: number;
  allPassed?: boolean;
  failedAssertions?: string[];
  assertions?: Array<{ name: string; passed: boolean; status?: string }>;
}

export interface AssertionRepairProposalRecord {
  id: string;
  proposalHash: string;
  collectionId: string;
  requestId: string;
  requestName: string;
  runId?: string;
  beforeEvidence?: AssertionRepairRunEvidence;
  baseScriptHash: string;
  proposedScript: string;
  createdAt: number;
  status: 'pending' | 'applying' | 'applied';
  verification?: AssertionRepairVerification;
}

export interface NewAssertionRepairProposal {
  collectionId: string;
  requestId: string;
  requestName: string;
  runId?: string;
  beforeEvidence?: AssertionRepairRunEvidence;
  baseScript: string;
  proposedScript: string;
}

const RUN_TTL_MS = 60 * 60 * 1000; // 1 hour

function cloneRepairEvidence(evidence: AssertionRepairRunEvidence): AssertionRepairRunEvidence {
  return {
    ...evidence,
    ...(evidence.failedAssertions ? { failedAssertions: [...evidence.failedAssertions] } : {}),
    ...(evidence.assertions ? { assertions: evidence.assertions.map((assertion) => ({ ...assertion })) } : {}),
  };
}

function cloneRepairVerification(verification: AssertionRepairVerification): AssertionRepairVerification {
  return {
    ...verification,
    ...(verification.before ? { before: cloneRepairEvidence(verification.before) } : {}),
    ...(verification.after ? { after: cloneRepairEvidence(verification.after) } : {}),
  };
}

export class McpRunStore {
  private readonly store = new Map<string, McpRunRecord>();
  private readonly assertionRepairProposals = new Map<string, AssertionRepairProposalRecord>();

  newId(): string {
    return `run_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  /** Hash a script for stale-preview detection without retaining another copy. */
  hashScript(script: string): string {
    return createHash('sha256').update(script, 'utf8').digest('hex');
  }

  /** Register a one-hour, content-bound assertion repair proposal. */
  createAssertionRepairProposal(input: NewAssertionRepairProposal): AssertionRepairProposalRecord {
    this.prune();
    const id = `repair_${this.newId()}`;
    const baseScriptHash = this.hashScript(input.baseScript);
    const proposalHash = createHash('sha256')
      .update(JSON.stringify([
        input.collectionId,
        input.requestId,
        input.runId ?? '',
        baseScriptHash,
        input.proposedScript,
      ]), 'utf8')
      .digest('hex');
    const record: AssertionRepairProposalRecord = {
      id,
      proposalHash,
      collectionId: input.collectionId,
      requestId: input.requestId,
      requestName: input.requestName,
      ...(input.runId ? { runId: input.runId } : {}),
      ...(input.beforeEvidence ? { beforeEvidence: cloneRepairEvidence(input.beforeEvidence) } : {}),
      baseScriptHash,
      proposedScript: input.proposedScript,
      createdAt: Date.now(),
      status: 'pending',
    };
    this.assertionRepairProposals.set(id, record);
    return { ...record, ...(record.beforeEvidence ? { beforeEvidence: cloneRepairEvidence(record.beforeEvidence) } : {}) };
  }

  getAssertionRepairProposal(id: string): AssertionRepairProposalRecord | undefined {
    const proposal = this.assertionRepairProposals.get(id);
    if (!proposal) return undefined;
    if (proposal.createdAt < Date.now() - RUN_TTL_MS) {
      this.assertionRepairProposals.delete(id);
      return undefined;
    }
    return { ...proposal, ...(proposal.beforeEvidence ? { beforeEvidence: cloneRepairEvidence(proposal.beforeEvidence) } : {}) };
  }

  markAssertionRepairApplied(id: string, verification: AssertionRepairVerification): void {
    const proposal = this.assertionRepairProposals.get(id);
    if (!proposal || proposal.status !== 'applying') throw new Error('Assertion repair proposal is not claimed for application');
    proposal.status = 'applied';
    proposal.verification = cloneRepairVerification(verification);
  }

  claimAssertionRepairProposal(id: string): boolean {
    const proposal = this.assertionRepairProposals.get(id);
    if (!proposal || proposal.status !== 'pending' || proposal.createdAt < Date.now() - RUN_TTL_MS) return false;
    proposal.status = 'applying';
    return true;
  }

  releaseAssertionRepairProposal(id: string): void {
    const proposal = this.assertionRepairProposals.get(id);
    if (proposal?.status === 'applying') proposal.status = 'pending';
  }

  updateAssertionRepairVerification(id: string, verification: AssertionRepairVerification): void {
    const proposal = this.assertionRepairProposals.get(id);
    if (!proposal || proposal.status !== 'applied') throw new Error('Assertion repair proposal has not been applied');
    proposal.verification = cloneRepairVerification(verification);
  }

  /** Allocate a new record, register it, and return it. */
  create(label: string, totalRequests: number): McpRunRecord {
    this.prune();
    const record: McpRunRecord = {
      id: this.newId(),
      status: 'running',
      suiteName: label,
      startedAt: Date.now(),
      progress: { completed: 0, total: totalRequests },
      summary: { passed: 0, failed: 0, total: 0, allPassed: false },
      failedRequests: [],
      allResults: [],
      reportPath: null,
    };
    this.store.set(record.id, record);
    return record;
  }

  get(id: string): McpRunRecord | undefined {
    return this.store.get(id);
  }

  /**
   * Return the record for the supplied run id, throwing a descriptive error if
   * the id is missing, not a string, or has expired.
   */
  require(runId: unknown): McpRunRecord {
    if (typeof runId !== 'string' || !runId) {
      throw new Error('"runId" is required');
    }
    const rec = this.store.get(runId);
    if (!rec) {
      throw new McpToolError('NOT_FOUND',
        `Run "${runId}" not found. It may have expired (1-hour TTL) or never existed.`
      );
    }
    return rec;
  }

  /** Remove records older than the TTL. Called automatically before each create(). */
  prune(): void {
    const cutoff = Date.now() - RUN_TTL_MS;
    for (const [id, rec] of this.store) {
      if (rec.startedAt < cutoff) this.store.delete(id);
    }
    for (const [id, proposal] of this.assertionRepairProposals) {
      if (proposal.createdAt < cutoff) this.assertionRepairProposals.delete(id);
    }
  }

  /** Iterate all stored run records (non-expired). */
  values(): IterableIterator<McpRunRecord> {
    return this.store.values();
  }

  /**
   * Best-effort cancellation: mark a running run as 'cancelled' so that the
   * execution loop can detect it and skip remaining requests.
   *
   * Returns `true` when the status was changed; `false` if the run doesn't
   * exist, has already finished, or is in an unmodifiable state.
   */
  cancel(id: string): boolean {
    const rec = this.store.get(id);
    if (!rec || rec.status !== 'running') return false;
    rec.status = 'cancelled';
    rec.completedAt = Date.now();
    return true;
  }
}
