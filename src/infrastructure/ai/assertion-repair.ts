/**
 * AI assertion repair.
 *
 * Turns a failed run into a validated proposal: the model rewrites the
 * post-response script, the proposal validator syntax-checks it (and optionally
 * runs it against the recorded response), and the caller decides whether to
 * preview/apply it. This module never writes to a collection.
 */

import { AssertionProposalValidator } from './proposals/validators';
import { AiProposalService } from './proposals/proposal-service';
import type { AiArtifactProposal, AiAssertionRunResult } from './proposals/types';
import type { IAiProvider } from './ai-provider';
import { extractJsonFromLlm, withAiRetry } from './ai-utils';

export interface AssertionRepairRequest {
  currentScript: string;
  request?: {
    name?: string;
    method?: string;
    url?: string;
  };
  response?: {
    status?: number;
    statusText?: string;
    headers?: Record<string, string>;
    body?: string;
  };
  failedAssertions?: Array<{ name: string; message?: string }>;
  businessContext?: string;
}

export interface AssertionRepairOptions {
  proposalService?: AiProposalService;
  /** Optional sandboxed runner; failures are reported as warnings, not truth. */
  assertionRunner?: (script: string) => Promise<AiAssertionRunResult> | AiAssertionRunResult;
  /** Response body truncation for the prompt (default 4000). */
  maxResponseChars?: number;
}

interface RepairModelOutput {
  script?: unknown;
  rationale?: unknown;
  evidence?: unknown;
}

function extractFencedScript(raw: string): string | undefined {
  const match = raw.match(/```(?:js|javascript)?\s*([\s\S]*?)```/);
  return match?.[1]?.trim() || undefined;
}

function parseRepairScript(raw: string): { script: string; rationale?: string; evidence: string[] } {
  const parsed = extractJsonFromLlm<RepairModelOutput>(raw);
  const script = typeof parsed?.script === 'string' && parsed.script.trim()
    ? parsed.script.trim()
    : extractFencedScript(raw) ?? (/pm\.|test\s*\(/.test(raw) ? raw.trim() : '');
  const rationale = typeof parsed?.rationale === 'string' ? parsed.rationale : undefined;
  const evidence = Array.isArray(parsed?.evidence)
    ? parsed.evidence.filter((entry): entry is string => typeof entry === 'string')
    : [];
  return { script, rationale, evidence };
}

function buildPrompt(input: AssertionRepairRequest, maxResponseChars: number): string {
  const lines: string[] = [
    'You repair Postman-style post-response test scripts for HTTP Forge.',
    'Return a COMPLETE replacement JavaScript script (not a diff).',
    '',
    `Request: ${input.request?.method ?? 'GET'} ${input.request?.url ?? ''}`.trim(),
    input.request?.name ? `Request name: ${input.request.name}` : '',
    input.response
      ? `Observed response: ${input.response.status ?? 'unknown'} ${input.response.statusText ?? ''}`.trim()
      : 'Observed response: (not available)',
    input.response?.headers
      ? `Observed headers: ${JSON.stringify(input.response.headers).slice(0, 800)}`
      : '',
    input.response?.body
      ? `Observed body (truncated):\n${input.response.body.slice(0, maxResponseChars)}`
      : '',
    input.failedAssertions?.length
      ? `Failed assertions:\n${input.failedAssertions.map((assertion) => `- ${assertion.name}${assertion.message ? `: ${assertion.message}` : ''}`).join('\n')}`
      : '',
    input.businessContext ? `Business context:\n${input.businessContext}` : '',
    '',
    'Current post-response script:',
    '```js',
    input.currentScript,
    '```',
    '',
    'Rules:',
    '- Keep assertions that still match observed behavior; fix stale or incorrect ones.',
    '- Prefer contract/business checks (status, key fields, types, auth) over trivial checks.',
    '- Do not invent fields that are not present in the observed response.',
    '- Use pm.test(), pm.response.to.have.status(), and pm.expect().',
    '- Do not perform network calls, file access, or side effects.',
    '',
    'Return ONLY valid JSON (no markdown fences):',
    '{"script":"<complete JS>","rationale":"<one sentence>","evidence":["<what you based this on>"]}',
  ];
  return lines.filter((line) => line !== '').join('\n');
}

/**
 * Propose (never apply) a repaired post-response script.
 *
 * The returned proposal carries validation results; `apply` is blocked when the
 * script has syntax errors. A failing recorded-response assertion is reported as
 * a warning so a human can review it.
 */
export async function proposeAssertionRepair(
  provider: IAiProvider,
  input: AssertionRepairRequest,
  options: AssertionRepairOptions = {},
): Promise<AiArtifactProposal<string>> {
  const proposalService = options.proposalService ?? new AiProposalService({
    validators: [new AssertionProposalValidator()],
  });
  const raw = await withAiRetry(() => provider.complete(
    buildPrompt(input, options.maxResponseChars ?? 4000),
  ));
  const parsed = parseRepairScript(raw);

  const evidence = [
    ...(input.request?.method && input.request?.url
      ? [`request:${input.request.method} ${input.request.url}`]
      : []),
    ...(input.response?.status !== undefined ? [`response-status:${input.response.status}`] : []),
    ...(input.failedAssertions ?? []).map((assertion) => `failed-assertion:${assertion.name}`),
    ...parsed.evidence,
  ];
  const failedCount = input.failedAssertions?.length ?? 0;

  return proposalService.propose(
    'assertions',
    parsed.script,
    {
      targetPath: 'postResponse',
      ...(options.assertionRunner ? { assertionRunner: options.assertionRunner } : {}),
    },
    {
      confidence: input.response ? 'medium' : 'low',
      evidence,
      preview: `Rewrite post-response script for "${input.request?.name ?? input.request?.url ?? 'request'}"${failedCount ? ` (${failedCount} failed assertion${failedCount === 1 ? '' : 's'})` : ''}`,
      warnings: parsed.rationale ? [`AI rationale: ${parsed.rationale}`] : [],
    },
  );
}
