/**
 * MCP Generic Tool Handler Contracts
 *
 * Each generic ("argument-selected") MCP tool is implemented by one
 * `McpToolHandler`. A registry maps tool names to handlers, so adding a
 * new tool means adding a handler — never editing a shared dispatcher.
 */

import type { Collection } from '../../types/collection';
import type { SharedProposalRegistry } from '../../infrastructure/proposals/shared-proposal-registry';
import type { McpRunStore } from '../mcp-run-store';
import type { GenericToolName } from '../mcp-tool-schemas';

import type { McpMutationPreviewMode } from '../../infrastructure/config';

export type McpAuditSource = 'extension' | 'cli' | 'mcp';

/** `required`: update/delete tools refuse to write without a matching previewHash. */
export type { McpMutationPreviewMode };

export type AssertionRepairAuditEvent = {
  type: 'proposal_created' | 'apply_authorized' | 'apply_rejected' | 'apply_completed';
  proposalId: string;
  proposalHash: string;
  collectionId: string;
  requestId: string;
  sourceRunId?: string;
  verificationStatus?: 'verified' | 'unresolved' | 'inconclusive';
  source?: McpAuditSource;
  actor?: string;
  summary?: string;
};

/** Append-only metadata sink for assertion repair lifecycle events. */
export interface IAssertionRepairAuditLog {
  append(event: AssertionRepairAuditEvent): Promise<void>;
}

/**
 * Metadata-only audit event for generic mutating tools. `apply` records an
 * explicit non-preview write (optionally bound to a preview hash);
 * `apply_rejected` records a stale preview hash that was refused.
 * Previews themselves are read-only and are not audited.
 */
export type McpMutationAuditEvent = {
  type: 'apply' | 'apply_rejected';
  tool: string;
  collectionId?: string;
  requestId?: string;
  target?: string;
  previewHash?: string;
  expectedPreviewHash?: string;
  boundToPreview?: boolean;
  reason?: 'stale-preview' | 'preview-required' | 'proposal-rejected';
  source?: McpAuditSource;
  actor?: string;
  summary?: string;
  runId?: string;
};

/** Append-only metadata sink for generic mutation preview/apply decisions. */
export interface IMcpMutationAuditLog {
  append(event: McpMutationAuditEvent): Promise<void>;
}

/** Services injected into every tool handler. */
export interface McpDispatchServices {
  collection: import('../../types/collection').ICollectionService;
  testSuite: import('../../infrastructure/test-suite/interfaces').ITestSuiteService;
  environmentConfig: import('../../types/environment-config').IEnvironmentConfigService;
  /** Read-only access to persisted run manifests, indexes and result details. */
  resultStorage: import('../../infrastructure/test-suite/result-storage').IResultStorageService;
  /** Absolute path to the workspace folder — used by AI-native tools. */
  workspaceFolder?: string;
  /** Absolute path to bundled documentation (e.g. extension resources/docs) — used by documentation tools. */
  docsPath?: string;
  /**
   * Optional AI provider. When supplied, AI-flavoured tools (e.g. assertion
   * suggestion, failure explanation) call a real LLM and fall back to their
   * built-in heuristics when absent or on provider errors.
   */
  aiProvider?: import('../../infrastructure/ai/ai-provider').IAiProvider;
  /** Host-owned, out-of-model approval prompt for assertion-repair writes. */
  assertionRepairApproval?: (request: {
    proposalId: string;
    proposalHash: string;
    collection: string;
    request: string;
    method: string;
    environment?: string;
    baseScript: string;
    proposedScript: string;
  }) => Promise<boolean>;
  /** Optional persistent audit sink; events contain identifiers and hashes only. */
  assertionRepairAuditLog?: IAssertionRepairAuditLog;
  /** Optional persistent audit sink for preview-bound applies / stale preview rejections. */
  mcpMutationAuditLog?: IMcpMutationAuditLog;
  /** Which host is calling the shared dispatcher; recorded in audit events. */
  auditSource?: McpAuditSource;
  /**
   * Whether update/delete tools require a `previewHash` from a prior dryRun.
   * Defaults to `required`; `optional` restores the legacy behaviour where a
   * write without a hash is accepted (a supplied hash is still checked).
   */
  mutationPreview?: McpMutationPreviewMode;
  /** Byte ceiling for one serialized result (`mcp.maxOutputBytes`); defaults to 64 KiB. */
  maxOutputBytes?: number;
  /** C-04 shared proposal registry (persisted when the runtime supplies a workspace store). */
  proposalRegistry?: SharedProposalRegistry;
}

/**
 * Callbacks for the four execution tools that differ between server
 * implementations. The extension uses CollectionRequestExecutor + executeSuite;
 * the core runtime uses the direct-execution functions.
 */
export interface McpRunCallbacks {
  runRequest: (
    col: Collection,
    requestId: string,
    args: Record<string, unknown>
  ) => Promise<unknown>;
  runFolder: (
    col: Collection,
    folderPath: string,
    args: Record<string, unknown>
  ) => Promise<unknown>;
  runCollection: (col: Collection, args: Record<string, unknown>) => Promise<unknown>;
  runSuite: (
    suiteId: string,
    suiteName: string,
    args: Record<string, unknown>
  ) => Promise<unknown>;
}

/** Everything a tool handler needs to do its job. */
export interface McpToolContext {
  /** The tool name constant from GENERIC_TOOL_NAMES. */
  tool: GenericToolName;
  /** Raw arguments object from the MCP tools/call payload. */
  args: Record<string, unknown>;
  /** Live service instances from either server's DI container. */
  services: McpDispatchServices;
  /** The caller's McpRunStore instance (each server owns one). */
  runStore: McpRunStore;
  /** Implementation-specific run-* execution callbacks. */
  callbacks: McpRunCallbacks;
  /** Snapshot of all collections (resolved once per dispatch). */
  collections: Collection[];
}

/**
 * A single tool handler. `toolNames` is the set of tool names this handler
 * implements (a handler may implement more than one, e.g. analyze_coverage
 * and ai_analyze_coverage share behaviour).
 */
export interface McpToolHandler {
  readonly toolNames: GenericToolName[];
  handle(ctx: McpToolContext): Promise<unknown> | unknown;
}
