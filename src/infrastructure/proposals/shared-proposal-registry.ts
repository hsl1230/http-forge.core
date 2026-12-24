/**
 * C-04 shared AI proposal registry. Persisted as one JSON file per proposal
 * under `.http-forge/proposals` when a directory is supplied, so pending
 * proposals survive restarts and stay inspectable on disk; in-memory
 * otherwise. Each process loads the directory once at construction.
 *
 * The first implementation covers assertion repair and structural improvement
 * proposals. It reuses the existing proposal validators/artifacts rather than
 * introducing a parallel validator layer; approval/apply/reject transitions are
 * explicit and can be audited by the caller.
 */

import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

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

/** On-disk record version; bump when SharedProposalRecord changes incompatibly. */
export const PROPOSAL_SCHEMA_VERSION = 1;

/** Decided (applied/rejected) proposals older than this are dropped on load. */
const DECIDED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export interface SharedProposalRegistryOptions {
  /**
   * Directory for one JSON file per proposal, e.g.
   * `<workspace>/.http-forge/proposals`. Omit for an in-memory registry
   * (tests and embedded hosts that do not want files).
   */
  directory?: string;
  /**
   * Run crash recovery on load: reset proposals left `applying` to
   * `pending` and prune old decided ones. Default true (the MCP runtime).
   * The CLI passes false so listing proposals never rewrites or deletes files
   * while an MCP server may be applying one.
   */
  recover?: boolean;
}

/** Workspace location of the persisted proposal registry. */
export function proposalRegistryDirectory(workspaceFolder: string): string {
  return path.join(workspaceFolder, '.http-forge', 'proposals');
}

function safeFileName(id: string): string {
  return `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json`;
}

export class SharedProposalRegistry {
  private readonly proposals = new Map<string, SharedProposalRecord>();
  private counter = 0;
  private readonly directory?: string;
  private readonly recover: boolean;

  constructor(options: SharedProposalRegistryOptions = {}) {
    this.directory = options.directory;
    this.recover = options.recover ?? true;
    if (this.directory) this.load(this.recover);
  }

  /**
   * Pick up changes another process (the CLI, a second MCP server) made since
   * this one loaded, so a proposal rejected elsewhere is not applied here.
   * The newer `updatedAt` wins.
   */
  private sync(): void {
    if (this.directory) this.load(false);
  }

  register(input: SharedProposalInput): SharedProposalRecord {
    const proposalHash = input.proposalHash ?? hashProposal(input);
    let id = input.id ?? `${input.kind}-${proposalHash.slice(0, 16)}-${++this.counter}`;
    while (!input.id && this.proposals.has(id)) {
      id = `${input.kind}-${proposalHash.slice(0, 16)}-${++this.counter}`;
    }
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
    this.persist(record);
    return deepClone(record);
  }

  /**
   * Load persisted proposals. On the initial load, a proposal left in
   * `applying` by an interrupted process returns to `pending`: its apply
   * re-verifies the content hash, so retrying is safe. A later sync keeps
   * `applying` as is, since another live process may be applying it.
   * Unreadable or future-version files are skipped.
   */
  private load(initial: boolean): void {
    const dir = this.directory!;
    let names: string[];
    try {
      names = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
    } catch {
      return;
    }
    const cutoff = Date.now() - DECIDED_RETENTION_MS;
    for (const name of names) {
      const file = path.join(dir, name);
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { schemaVersion?: number; record?: SharedProposalRecord };
        if (parsed.schemaVersion !== PROPOSAL_SCHEMA_VERSION || !parsed.record?.id) continue;
        const record = parsed.record;
        if ((record.state === 'applied' || record.state === 'rejected') && record.updatedAt < cutoff) {
          if (initial) fs.rmSync(file, { force: true });
          this.proposals.delete(record.id);
          continue;
        }
        if (initial && record.state === 'applying') {
          // Persist the reset so a later sync does not read `applying` back.
          record.state = 'pending';
          record.updatedAt = Date.now();
          this.proposals.set(record.id, record);
          this.persist(record);
          continue;
        }
        const known = this.proposals.get(record.id);
        if (!known || record.updatedAt >= known.updatedAt) this.proposals.set(record.id, record);
      } catch {
        // Skip a corrupt file rather than failing the whole MCP runtime.
      }
    }
    this.counter = Math.max(this.counter, this.proposals.size);
  }

  private persist(record: SharedProposalRecord): void {
    if (!this.directory) return;
    try {
      fs.mkdirSync(this.directory, { recursive: true });
      const file = path.join(this.directory, safeFileName(record.id));
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify({ schemaVersion: PROPOSAL_SCHEMA_VERSION, record }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, file);
    } catch {
      // Persistence is best-effort; the in-memory state stays authoritative for this process.
    }
  }

  list(filter: SharedProposalListFilter = {}): SharedProposalRecord[] {
    this.sync();
    return [...this.proposals.values()]
      .filter((p) => (!filter.kind || p.kind === filter.kind) && (!filter.state || p.state === filter.state))
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id))
      .map((p) => deepClone(p));
  }

  get(id: string): SharedProposalRecord | undefined {
    this.sync();
    const found = this.proposals.get(id);
    return found ? deepClone(found) : undefined;
  }

  reject(id: string, reason?: string): SharedProposalRecord | undefined {
    this.sync();
    const record = this.proposals.get(id);
    if (!record || record.state !== 'pending') return undefined;
    record.state = 'rejected';
    record.rejectionReason = reason;
    record.updatedAt = Date.now();
    this.persist(record);
    return deepClone(record);
  }

  claim(id: string): SharedProposalRecord | undefined {
    this.sync();
    const record = this.proposals.get(id);
    if (!record || record.state !== 'pending') return undefined;
    record.state = 'applying';
    record.updatedAt = Date.now();
    this.persist(record);
    return deepClone(record);
  }

  markApplied(id: string): SharedProposalRecord | undefined {
    this.sync();
    const record = this.proposals.get(id);
    if (!record || (record.state !== 'pending' && record.state !== 'applying')) return undefined;
    record.state = 'applied';
    record.updatedAt = Date.now();
    this.persist(record);
    return deepClone(record);
  }
}

/** Recompute the hash used for a proposal without exposing it in the audit log. */
export function proposalHashOf(input: SharedProposalInput): string {
  return hashProposal(input);
}
