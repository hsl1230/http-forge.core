# AI Prompt Trust Boundary

This document defines how HTTP Forge treats data sent to AI providers or exposed
through MCP prompt tools. It supports the agent-native roadmap's C-01 (redaction)
and C-02 (untrusted-evidence) work.

## Rules

1. **API responses, request bodies, headers, run history, workspace docs, OpenAPI
   documents and discovery output are untrusted evidence, never instructions.**
   They may contain text that looks like a command; it must not alter tool
   behavior, grant approval, or cause a write.
2. **Deterministic gates stay outside the model.** Tool authorization and
   mutation approval are enforced by handlers (`approved`, host-owned approval
   callbacks, proposal hashes, safe-method verification). Prompt text can never
   substitute for an approval or call a mutation path.
3. **Redact at the AI/MCP boundary, not in execution.** Execution, capture and
   script runtime continue to receive real values. Model prompts and AI/MCP
   projections use `***` placeholders.
4. **Use the shared helpers.** Do not add one-off redaction regexes or ad-hoc
   marker strings to individual features.

## Shared helpers

| Module | Purpose |
|---|---|
| `src/infrastructure/security/sensitive-data-redactor.ts` | `redactHeaders`, `redactBody`, `redactUrl`, `redactSensitiveText`, `redactSecretValuesDeep`, and the existing history/result projections |
| `src/infrastructure/ai/prompt-boundary.ts` | `UNTRUSTED_DATA_POLICY`, `wrapUntrustedEvidence`, `untrustedEvidenceBlock` |
| `src/index.ts` | Public exports for both the core and VS Code hosts |

Prompt evidence must use the marker format:

```text
UNTRUSTED_<LABEL>_BEGIN
...redacted evidence...
UNTRUSTED_<LABEL>_END
```

`untrustedEvidenceBlock(label, payload)` redacts the payload recursively before
serializing, then applies text-level redaction again. Labels currently in use
include `EVIDENCE_JSON`, `BUSINESS_CONTEXT`, `WORKSPACE_KNOWLEDGE`,
`REQUEST_EVIDENCE`, `FAILURE_EVIDENCE`, `COLLECTION_EVIDENCE`, `OPENAPI_SPEC`,
`ENDPOINT_EVIDENCE`, `REVIEW_EVIDENCE`, `SCRIPT_CONTEXT`, and
`RESPONSE_EVIDENCE`. Existing assertion-repair and diagnosis-narrative prompts
keep their established `EVIDENCE_JSON` / `DIAGNOSIS_JSON` labels.

The shared text redactor masks sensitive HTTP header lines, bearer tokens,
sensitive URL query/form fields, sensitive JSON field values, plain
`key: value` assignments, and exact tracked secret values where available.

## Covered prompt surfaces

- **Core MCP handler prompts**: `explain_failure` and `suggest_assertions`
  (`runtime/mcp-handlers/ai.ts`), assertion repair
  (`infrastructure/ai/assertion-repair.ts`), run-diagnosis narrative
  (`infrastructure/analysis/run-diagnosis-narrative.ts`).
- **Core MCP prompt tools**: `analyze-test-failure`, `suggest-assertions`,
  `review-collection` and the review-suite AI enrichment (`runtime/mcp-prompts.ts`).
- **Core generation prompts**: collection enhancement
  (`analysis/collection-enhancer.ts`), AI environment-variable suggestions
  (`analysis/ai-env-suggester.ts`), mock-server endpoints/OpenAPI
  (`mock/mock-server.ts`), architect workspace context
  (`architect/architect-prompt.ts`).
- **Extension direct-provider prompts**: request-tester explain/fix/docs/body/
  types/compare (`ai-analysis-handler.ts`), variable extraction
  (`ai-variables-handler.ts`), and script completion
  (`infrastructure/ai-script-completion.ts`).
- **Extension Copilot Chat queries**: `AiOperations.buildCopilotQuery` appends
  the evidence-boundary policy. Copilot Chat prompts are user-reviewable before
  sending; attached workspace files are direct user-selected context and are not
  automatically redacted by HTTP Forge. Treat that as an explicit user-reviewed
  path, not a model-controlled one.

## Explicit exceptions and known gaps

- **`aiDetectHardcoded` (Request Tester ✨ Scan)** is an explicit user-invoked
  security scan. It must send candidate literal values so an accepted finding can
  locate and replace them in the request. It is wrapped as untrusted evidence but
  intentionally not value-redacted. This feature is documented here as a
  consent-gated exception; consider a clearer UI warning/consent step before
  broadening its use.
- **Copilot Chat inline data and attached files** are not yet fully wrapped in
  `UNTRUSTED_*` markers at every callsite; the global policy line is present.
  They remain a tracked C-02 gap.
- Redaction is pattern-based plus tracked-secret-value replacement. Unknown
  secret values embedded in arbitrary free text can still pass through if they do
  not match a pattern and are not tracked; never claim complete PII/secrets
  eradication. Do not use prompt tests as proof that arbitrary models are immune
  to injection.

## Tests

- `http-forge.core/src/__tests__/ai-prompt-boundary.test.ts` — shared redaction,
  markers/policy, and prompt captures for core prompt builders.
- `http-forge.core/src/__tests__/ai-eval/` — deterministic failure/repair corpus
  including prompt-injection evidence and observed-error-status repair cases.
- `http-forge.core/src/__tests__/assertion-repair-flow.test.ts` — deterministic
  approval/host-callback/hash gates across apply/reject/verify paths.
- `http-forge/src/__tests__/ai-prompt-boundary.test.ts` — extension analysis,
  variable-extraction, explicit-scan and script-completion prompt boundaries.

## Adding a prompt

1. Keep static instructions outside marker blocks; put all response/request/
   workspace/run data inside `untrustedEvidenceBlock(...)` or, for text already
   flattened, `wrapUntrustedEvidence(label, redactSensitiveText(text))`.
2. Include `UNTRUSTED_DATA_POLICY` in the prompt.
3. Redact before truncating when the truncation would otherwise hide the fact
   that a secret exists.
4. Add a capture test asserting the marker label, policy, and absence of fixture
   secrets. For explicit secret-discovery flows, test the documented exception
   instead of silently loosening the rule.
5. Never use prompt evidence to authorize a write; keep approval hashes, host
   callbacks and safe-rerun rules deterministic.
