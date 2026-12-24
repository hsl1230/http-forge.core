/**
 * Shared mutation preview contract for MCP tools.
 *
 * A preview computes the exact before/after diff and a content-bound hash
 * without writing to the collection, suite or environment stores. Applying a
 * change passes `previewHash` back (required unless the host opts into
 * `mutationPreview: "optional"`); the hash covers the proposed change and a
 * fingerprint of the target's current state, so a preview from an older state
 * cannot silently apply to a changed target. Previews are
 * read-only and are never written to the mutation audit log; applies and
 * rejected applies are.
 */

import { createHash } from 'crypto';
import { diffLines, type DiffHunk } from '../../infrastructure/api-discovery/drift-engine';
import { McpToolError } from '../mcp-errors';
import type { McpDispatchServices } from './types';

export interface PreviewValidation {
  valid: boolean;
  errors: string[];
}

export interface MutationPreview<TTarget> {
  preview: true;
  dryRun: true;
  target: TTarget;
  diff: DiffHunk[];
  previewHash: string;
  validation?: PreviewValidation;
  requiresConfirmation?: true;
  hint: string;
}

export interface MutationAuditTarget {
  tool: string;
  collectionId?: string;
  requestId?: string;
  target?: string;
}

export function renderPreviewValue(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2);
}

export function previewHashOf(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts), 'utf8').digest('hex');
}

export function buildPreview<TTarget>(input: {
  target: TTarget;
  before: unknown;
  after: unknown;
  hashParts: unknown;
  validation?: PreviewValidation;
  requiresConfirmation?: true;
  hint?: string;
}): MutationPreview<TTarget> {
  return {
    preview: true,
    dryRun: true,
    target: input.target,
    diff: diffLines(renderPreviewValue(input.before), renderPreviewValue(input.after)),
    previewHash: previewHashOf(input.hashParts),
    ...(input.validation ? { validation: input.validation } : {}),
    ...(input.requiresConfirmation ? { requiresConfirmation: true } : {}),
    hint: input.hint
      ?? 'Preview only — no changes were written. Re-run without dryRun and with this previewHash to apply.',
  };
}

export function buildDeletePreview<TTarget>(input: {
  target: TTarget;
  removed: unknown;
  hashParts: unknown;
  hint?: string;
}): MutationPreview<TTarget> {
  return buildPreview({
    target: input.target,
    before: input.removed,
    after: '',
    hashParts: input.hashParts,
    requiresConfirmation: true,
    hint: input.hint
      ?? 'Preview only — nothing was deleted. Re-run without dryRun, with confirm:true and with this previewHash to delete.',
  });
}

export function validationFromErrors(errors: string[]): PreviewValidation {
  return { valid: errors.length === 0, errors };
}

/**
 * Fingerprint the current state of a mutation target so it can be folded into
 * `hashParts`. Including it binds a preview to the content that was reviewed:
 * if the target changes between preview and apply, the recomputed hash
 * differs and the apply is rejected as stale.
 */
export function stateFingerprint(value: unknown): string {
  return previewHashOf(value === undefined ? null : value);
}

/**
 * Bind an apply to a prior preview. With the default `required` mode a call
 * without `previewHash` is refused (and audited) so an agent cannot skip the
 * review step, unless the caller marks the write `additive` (it replaces or
 * removes no existing content). A hash that no longer matches the recomputed one is rejected
 * as stale in every mode. Callers must recompute `expectedHash` from the
 * current target state and write without awaiting anything else in between.
 */
export async function assertPreviewFresh(
  args: Record<string, unknown>,
  expectedHash: string,
  services: McpDispatchServices,
  audit: MutationAuditTarget,
  options: { additive?: boolean } = {},
): Promise<void> {
  const provided = typeof args.previewHash === 'string' ? args.previewHash.trim() : '';
  if (provided === expectedHash) return;
  if (!provided) {
    // A purely additive write (the target has no existing content) cannot
    // overwrite anything a human reviewed, so it does not need a preview.
    if (options.additive || (services.mutationPreview ?? 'required') === 'optional') return;
    await services.mcpMutationAuditLog?.append({
      type: 'apply_rejected',
      ...audit,
      expectedPreviewHash: expectedHash,
      reason: 'preview-required',
      source: services.auditSource ?? 'mcp',
    });
    throw new McpToolError(
      'NEEDS_APPROVAL',
      `Preview required: call ${audit.tool} with the same arguments and dryRun:true, review the returned diff, ` +
        'then repeat the call with previewHash set to the returned value.',
    );
  }
  await services.mcpMutationAuditLog?.append({
    type: 'apply_rejected',
    ...audit,
    previewHash: provided,
    expectedPreviewHash: expectedHash,
    reason: 'stale-preview',
    source: services.auditSource ?? 'mcp',
  });
  throw new McpToolError(
    'NEEDS_APPROVAL',
    'Preview is stale: the target or proposed change changed since preview. Request a new preview before applying.',
  );
}

/** Record an apply that crossed the explicit non-preview write path. */
export async function recordAppliedMutation(
  services: McpDispatchServices,
  audit: MutationAuditTarget,
  previewHash: string,
  boundToPreview: boolean,
): Promise<void> {
  await services.mcpMutationAuditLog?.append({
    type: 'apply',
    ...audit,
    previewHash,
    boundToPreview,
    source: services.auditSource ?? 'mcp',
  });
}
