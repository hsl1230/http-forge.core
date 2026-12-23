/**
 * F-01 reviewable drift-maintenance workflow.
 *
 * Pure orchestration over existing drift/proposal primitives. It never writes
 * merged files: callers receive a reviewable report/diff and must keep the
 * developer approval step. Conflicts block automatic application.
 */

import {
  applyRegenerated,
  detectProjectDrift,
  proposeSuiteUpdates,
  type GeneratedSuite,
  type SuiteUpdateProposal,
  type ThreeWayDiff,
} from '../api-discovery/drift-engine';

export interface MaintenanceSuiteInput extends GeneratedSuite {
  currentContent: string;
}

export interface MaintenancePolicy {
  enabled?: boolean;
  projectPath?: string;
  storedGitHash?: string;
  storedScannedAt?: string;
  staleEndpointIds?: string[];
  suites?: Array<{ id: string; name?: string; currentContent: string; derivedFrom?: string[] }>;
  baseContent?: Record<string, string>;
  regeneratedContent?: Record<string, string>;
  reportPath?: string;
  timeoutMs?: number;
}

export interface MaintenanceAction {
  suiteId: string;
  suiteName: string;
  affectedEndpointIds: string[];
  hasConflicts: boolean;
  changed: boolean;
  userEditedLineCount: number;
  canApply: boolean;
  conflictCount: number;
  /** Present only when explicitly non-conflicting; never written by this workflow. */
  mergedContent?: string;
  hint: string;
}

export interface MaintenanceReport {
  status: 'ok' | 'stale' | 'unknown';
  drift?: { status: string; reason?: string; gitHash?: string | null };
  actionPlan: Array<{ suiteId: string; suiteName: string; endpointIds: string[]; hasConflicts: boolean }>;
  proposals: Array<{
    suiteId: string;
    suiteName: string;
    changed: boolean;
    userEditedLineCount: number;
    hasConflicts: boolean;
    diff: ThreeWayDiff;
  }>;
  actions: MaintenanceAction[];
  conflicts: number;
  writeAllowed: boolean;
  reportPath?: string;
}

export function runMaintenanceWorkflow(policy: MaintenancePolicy): MaintenanceReport {
  const suites: MaintenanceSuiteInput[] = (policy.suites ?? []).map((suite) => ({
    id: suite.id,
    name: suite.name ?? suite.id,
    currentContent: suite.currentContent,
    derivedFrom: suite.derivedFrom ?? [],
  }));
  const staleEndpointIds = policy.staleEndpointIds ?? [];

  let drift: MaintenanceReport['drift'];
  let status: MaintenanceReport['status'] = 'ok';
  if (policy.projectPath && (policy.storedGitHash || policy.storedScannedAt)) {
    const detected = detectProjectDrift(policy.projectPath, {
      gitHash: policy.storedGitHash,
      scannedAt: policy.storedScannedAt ?? new Date(0).toISOString(),
    });
    drift = {
      status: detected.status,
      reason: detected.reason,
      gitHash: detected.currentFreshness.gitHash ?? null,
    };
    status = detected.status === 'stale' ? 'stale' : detected.status === 'current' ? 'ok' : 'unknown';
  } else if (policy.projectPath) {
    status = 'unknown';
  }

  const proposals: SuiteUpdateProposal[] = staleEndpointIds.length > 0 && suites.length > 0
    ? proposeSuiteUpdates(staleEndpointIds, suites, policy.baseContent ?? {}, policy.regeneratedContent ?? {})
    : [];

  const actions: MaintenanceAction[] = proposals.map((proposal) => {
    const suite = suites.find((s) => s.id === proposal.suiteId);
    const current = suite?.currentContent ?? '';
    const regenerated = policy.regeneratedContent?.[proposal.suiteId] ?? '';
    const base = policy.baseContent?.[proposal.suiteId] ?? '';
    const applied = applyRegenerated(proposal, current, regenerated, base);
    return {
      suiteId: proposal.suiteId,
      suiteName: proposal.suiteName,
      affectedEndpointIds: proposal.affectedEndpointIds,
      hasConflicts: proposal.hasConflicts,
      changed: proposal.diff.changed,
      userEditedLineCount: proposal.diff.userEditedLineCount,
      canApply: applied.canApply,
      conflictCount: applied.conflicts,
      ...(applied.canApply && proposal.hasConflicts === false ? { mergedContent: applied.merged } : {}),
      hint: proposal.hasConflicts
        ? 'User edits overlap regeneration — conflicts block automatic application; request developer approval.'
        : proposal.diff.changed
          ? 'No conflicts — review the diff, then apply through the explicit approval path.'
          : 'No change required.',
    };
  });

  const conflicts = actions.filter((action) => action.hasConflicts).length;
  return {
    status,
    ...(drift ? { drift } : {}),
    actionPlan: proposals.map((p) => ({
      suiteId: p.suiteId,
      suiteName: p.suiteName,
      endpointIds: p.affectedEndpointIds,
      hasConflicts: p.hasConflicts,
    })),
    proposals: proposals.map((p) => ({
      suiteId: p.suiteId,
      suiteName: p.suiteName,
      changed: p.diff.changed,
      userEditedLineCount: p.diff.userEditedLineCount,
      hasConflicts: p.hasConflicts,
      diff: p.diff,
    })),
    actions,
    conflicts,
    writeAllowed: false,
    ...(policy.reportPath ? { reportPath: policy.reportPath } : {}),
  };
}
