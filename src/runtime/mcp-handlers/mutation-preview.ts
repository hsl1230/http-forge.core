/**
 * Shared mutation preview contract for MCP tools.
 *
 * A preview computes the exact before/after diff and a content-bound hash
 * without writing to the collection, suite or environment stores. Applying a
 * change may pass `previewHash` back; a stale hash is rejected so a preview
 * from an older state cannot silently apply to a changed target. Previews are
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
      ?? 'Preview only — no changes were written. Re-run without dryRun (optionally with this previewHash) to apply.',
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
      ?? 'Preview only — nothing was deleted. Re-run without dryRun and with confirm:true (optionally with this previewHash) to delete.',
  });
}

export function validationFromErrors(errors: string[]): PreviewValidation {
  return { valid: errors.length === 0, errors };
}

/**
 * Reject a stale preview hash and record the rejected apply attempt. A call
 * without previewHash is accepted for backward compatibility (the hash is
 * still computed and recorded on the resulting apply event).
 */
export async function assertPreviewFresh(
  args: Record<string, unknown>,
  expectedHash: string,
  services: McpDispatchServices,
  audit: MutationAuditTarget,
): Promise<void> {
  const provided = typeof args.previewHash === 'string' ? args.previewHash : '';
  if (!provided || provided === expectedHash) return;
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
