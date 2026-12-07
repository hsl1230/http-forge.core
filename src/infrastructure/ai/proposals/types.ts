/**
 * AI artifact proposals.
 *
 * Every AI mutation is represented as a proposal with provenance, evidence,
 * validation, and a preview. Applying a proposal is an explicit second step,
 * and invalid proposals cannot be applied.
 */

export type AiArtifactKind =
  | 'openapi'
  | 'suite'
  | 'assertions'
  | 'environment'
  | 'docs'
  | 'request';

export type AiProposalConfidence = 'high' | 'medium' | 'low';

export interface AiAssertionRunFailure {
  name: string;
  error: string;
}

export interface AiAssertionRunResult {
  passed: string[];
  failed: AiAssertionRunFailure[];
}

export interface AiValidationContext {
  /** Request ids that suite nodes may reference. */
  knownRequestIds?: Iterable<string>;
  /** Downgrade unknown request ids to warnings instead of fatal errors. */
  allowUnknownRequestIds?: boolean;
  /** Target file path; used to decide whether secrets may be committed. */
  targetPath?: string;
  /** Recorded response for optional assertion execution. */
  response?: unknown;
  /** Optional sandboxed assertion runner. Failures become warnings, never truth. */
  assertionRunner?: (script: string, context: AiValidationContext) => Promise<AiAssertionRunResult> | AiAssertionRunResult;
}

export interface AiValidationResult {
  valid: boolean;
  fatal: string[];
  warnings: string[];
  /** Validator-cleaned artifact, used by apply when present. */
  normalized?: unknown;
}

export interface AiValidator<T = unknown> {
  readonly kind: AiArtifactKind;
  validate(artifact: T, context: AiValidationContext): Promise<AiValidationResult>;
}

export interface AiArtifactProposal<T> {
  kind: AiArtifactKind;
  artifact: T;
  confidence: AiProposalConfidence;
  evidence: string[];
  warnings: string[];
  /** Human-readable explanation of what will change. */
  preview: string;
  /** Validation results; apply is blocked when any fatal issue exists. */
  validation: AiValidationResult;
}

export interface AiProposalOptions {
  confidence?: AiProposalConfidence;
  evidence?: string[];
  preview?: string;
  warnings?: string[];
}

export interface AiProposalProvenance {
  ai_generated: true;
  kind: AiArtifactKind;
  confidence: AiProposalConfidence;
  evidence: string[];
}

export interface AiProposalApplyResult<T, R> {
  proposal: AiArtifactProposal<T>;
  result: R;
  provenance: AiProposalProvenance;
}

export interface AiProposalServiceOptions {
  /** Override the default validator registry (tests, custom artifacts). */
  validators?: AiValidator[];
}

export interface IAiProposalService {
  propose<T>(
    kind: AiArtifactKind,
    artifact: T,
    context?: AiValidationContext,
    options?: AiProposalOptions,
  ): Promise<AiArtifactProposal<T>>;
  apply<T, R>(
    proposal: AiArtifactProposal<T>,
    apply: (artifact: T, provenance: AiProposalProvenance) => Promise<R> | R,
  ): Promise<AiProposalApplyResult<T, R>>;
}
