/**
 * C-04 shared AI proposal registry (in-memory, per MCP runtime).
 *
 * The first implementation covers assertion repair and structural improvement
 * proposals. It reuses the existing proposal validators/artifacts rather than
 * introducing a parallel validator layer; approval/apply/reject transitions are
 * explicit and can be audited by the caller.
 */

import { createHash } from 'crypto';

export type SharedProposalKind = 'assertion_repair' | 'structural_improvement';
export type SharedProposalState = 'pending' | 'applying' | 'applied' | 'rejected';

export interface SharedProposalInput {
  kind: SharedProposalKind;
  id?: string;
  target: Record<string, unknown>;
  preview: string;
  artifact: unknown;
  validation?: { valid: boolean; errors?: string[] };
  evidence?: string[];
  /** Optional human-readable diff lines shown in proposal listings. */
  diff?: string[];
  proposalHash?: string;
}

export interface SharedProposalRecord extends SharedProposalInput {
  id: string;
  proposalHash: string;
  state: SharedProposalState;
  createdAt: number;
  updatedAt: number;
  rejectionReason?: string;
}

export interface SharedProposalListFilter {
  kind?: SharedProposalKind;
  state?: SharedProposalState;
}

function deepClone<T>(value: T): T {
  try { return JSON.parse(JSON.stringify(value)) as T; } catch { return value; }
}

function hashProposal(input: SharedProposalInput): string {
  return createHash('sha256').update(JSON.stringify({
    kind: input.kind,
    target: input.target,
    artifact: input.artifact,
    preview: input.preview,
    diff: input.diff ?? [],
  }), 'utf8').digest('hex');
}

export class SharedProposalRegistry {
  private readonly proposals = new Map<string, SharedProposalRecord>();
  private counter = 0;

  register(input: SharedProposalInput): SharedProposalRecord {
    const proposalHash = input.proposalHash ?? hashProposal(input);
    const id = input.id ?? `${input.kind}-${proposalHash.slice(0, 16)}-${++this.counter}`;
    const now = Date.now();
    const record: SharedProposalRecord = {
      ...deepClone(input),
      id,
      proposalHash,
      state: 'pending',
      createdAt: now,
      updatedAt: now,
    };
    this.proposals.set(id, record);
    return record;
  }

  list(filter: SharedProposalListFilter = {}): SharedProposalRecord[] {
    return [...this.proposals.values()]
      .filter((p) => (!filter.kind || p.kind === filter.kind) && (!filter.state || p.state === filter.state))
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .map((p) => deepClone(p));
  }

  get(id: string): SharedProposalRecord | undefined {
    const found = this.proposals.get(id);
    return found ? deepClone(found) : undefined;
  }

  reject(id: string, reason?: string): SharedProposalRecord | undefined {
    const record = this.proposals.get(id);
    if (!record || record.state !== 'pending') return undefined;
    record.state = 'rejected';
    record.rejectionReason = reason;
    record.updatedAt = Date.now();
    return deepClone(record);
  }

  claim(id: string): SharedProposalRecord | undefined {
    const record = this.proposals.get(id);
    if (!record || record.state !== 'pending') return undefined;
    record.state = 'applying';
    record.updatedAt = Date.now();
    return deepClone(record);
  }

  markApplied(id: string): SharedProposalRecord | undefined {
    const record = this.proposals.get(id);
    if (!record || (record.state !== 'pending' && record.state !== 'applying')) return undefined;
    record.state = 'applied';
    record.updatedAt = Date.now();
    return deepClone(record);
  }
}

/** Recompute the hash used for a proposal without exposing it in the audit log. */
export function proposalHashOf(input: SharedProposalInput): string {
  return hashProposal(input);
}
