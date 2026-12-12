/**
 * AI proposal service.
 *
 * Proposals are the only path from model output to a mutation: validate first,
 * preview always, and apply explicitly. The service is provider-agnostic and
 * deterministic; it never calls an AI provider itself.
 */

import { createDefaultAiValidators } from './validators';
import type {
  AiArtifactKind,
  AiArtifactProposal,
  AiProposalApplyResult,
  AiProposalOptions,
  AiProposalProvenance,
  AiProposalServiceOptions,
  AiValidationContext,
  AiValidationResult,
  AiValidator,
  IAiProposalService,
} from './types';

function summarize(artifact: unknown): string {
  if (typeof artifact === 'string') {
    const firstLine = artifact.split(/\r?\n/).find((line) => line.trim()) ?? '';
    return `${artifact.length} chars${firstLine ? `: ${firstLine.slice(0, 80)}` : ''}`;
  }
  if (Array.isArray(artifact)) return `${artifact.length} item(s)`;
  if (artifact && typeof artifact === 'object') {
    const keys = Object.keys(artifact as Record<string, unknown>);
    return keys.length > 0 ? `fields: ${keys.slice(0, 8).join(', ')}` : 'empty object';
  }
  return String(artifact);
}

function defaultPreview(kind: AiArtifactKind, artifact: unknown): string {
  return `Apply AI ${kind} proposal (${summarize(artifact)})`;
}

function failedValidation(message: string): AiValidationResult {
  return { valid: false, fatal: [message], warnings: [] };
}

export class AiProposalService implements IAiProposalService {
  private readonly validators: AiValidator[];

  constructor(options: AiProposalServiceOptions = {}) {
    this.validators = options.validators ?? createDefaultAiValidators();
  }

  async propose<T>(
    kind: AiArtifactKind,
    artifact: T,
    context: AiValidationContext = {},
    options: AiProposalOptions = {},
  ): Promise<AiArtifactProposal<T>> {
    const validator = this.validators.find((candidate) => candidate.kind === kind);
    let validation: AiValidationResult;
    if (!validator) {
      validation = failedValidation(`No validator registered for AI artifact kind "${kind}"`);
    } else {
      try {
        validation = await validator.validate(artifact, context);
      } catch (error) {
        validation = failedValidation(
          `Validator for "${kind}" failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }

    return {
      kind,
      artifact,
      confidence: options.confidence ?? 'medium',
      evidence: options.evidence ?? [],
      warnings: [...(options.warnings ?? []), ...validation.warnings],
      preview: options.preview ?? defaultPreview(kind, artifact),
      validation,
    };
  }

  async apply<T, R>(
    proposal: AiArtifactProposal<T>,
    apply: (artifact: T, provenance: AiProposalProvenance) => Promise<R> | R,
  ): Promise<AiProposalApplyResult<T, R>> {
    if (!proposal.validation.valid || proposal.validation.fatal.length > 0) {
      throw new Error(
        `Refusing to apply invalid AI ${proposal.kind} proposal: ${proposal.validation.fatal.join('; ')}`,
      );
    }

    const provenance: AiProposalProvenance = {
      ai_generated: true,
      kind: proposal.kind,
      confidence: proposal.confidence,
      evidence: [...proposal.evidence],
    };
    const artifact = (proposal.validation.normalized ?? proposal.artifact) as T;
    const result = await apply(artifact, provenance);
    return { proposal, result, provenance };
  }
}
