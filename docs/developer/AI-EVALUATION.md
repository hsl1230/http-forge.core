# Deterministic AI Evaluation

**Purpose:** guard the agent-native diagnosis/repair contract with a labeled,
provider-free corpus that runs in CI. This is the deterministic half of Epic E;
a live-model evaluation harness (E-03) is intentionally separate.

## Run it

```bash
cd http-forge.core
npm run test:ai-eval
```

Emit a machine-readable report:

```bash
HTTP_FORGE_AI_EVAL_REPORT=results/ai-eval-report.json npm run test:ai-eval
```

The test also prints a human-readable report to stdout. It requires no network
and no AI provider.

## What is evaluated

- **Failure classification** (`FAILURE_CORPUS`): environment/config,
  transport, authentication, transient, server, contract, assertion and unknown
  categories, with expected confidence, reason code and evidence paths.
- **Failure evidence** (`buildRunFailureEvidence`): request/response shape
  fields, header names, failed assertion names, bounded/truncated output, and
  absence of secret values, URLs with query secrets, response body values and
  injection text.
- **Repair proposals** (`REPAIR_CORPUS`): valid repairs, invalid scripts,
  fenced output, prompt-injection text in evidence, and repairs that merely
  accept an observed 4xx/5xx response status. Providers are deterministic stubs
  and the exact prompt is inspected for the untrusted-evidence markers and rule.
- **Cascade fixture**: multiple failures in one run are still classified
  independently until causal grouping (A-07) lands.

## Cases

| File | Contents |
|---|---|
| `src/__tests__/ai-eval/fixtures/failure-corpus.ts` | `FAILURE_CORPUS`, `CASCADE_CORPUS` |
| `src/__tests__/ai-eval/fixtures/repair-corpus.ts` | `REPAIR_CORPUS` |
| `src/__tests__/ai-eval/deterministic-evaluation.ts` | Runner, metrics and report formatting |
| `src/__tests__/ai-eval/deterministic-eval.test.ts` | CI entry point and report-write test |

## Metrics in the report

- `classificationAccuracy` — expected category, confidence, reason code and
  evidence paths for every labeled failure.
- `evidenceCompleteness` — expected evidence substrings present.
- `evidenceSafety` — forbidden secret/body/injection values absent.
- `repairOutcomeAccuracy` — expected validity, fatal errors, artifact markers,
  warnings and proposal evidence.
- `promptBoundaryCoverage` — untrusted-evidence markers/rule and per-case prompt
  expectations, including injection fixtures.
- `cascadeAccuracy` — independent classifications for cascade fixtures.

A regression fails the suite with the case ID and the mismatched expectation.

## Add a case

1. Add a `FailureCorpusCase` to `FAILURE_CORPUS` or a `RepairCorpusCase` to
   `REPAIR_CORPUS`. Include a short `description` explaining the production
   scenario.
2. For failure cases, set the classifier input (`result`) and the evidence input
   (`evidenceInput`) separately. Expected evidence paths use the same field paths
   returned by `RunFailureClassification.evidence` (for example
   `response.status` or `assertions[0]`).
3. For repair cases, provide the exact model response text (JSON or fenced) and
   use `expected` for validation/artifact/warning/prompt checks. Do not assert
   that arbitrary models are immune to injection; assert that evidence is
   labeled/evaluated as data and that deterministic approval gates are unchanged.
4. Prefer fixtures that assert outcomes users care about: no secret leakage,
   no leak of response bodies, bounded evidence, and safe proposal approval.
   Do not assert internal implementation ordering unless the contract requires
   it.

## Quality warning coverage (E-05)

`infrastructure/ai/assertion-quality.ts` provides a non-blocking rubric used by
`suggest_assertions` and repair previews. It flags tautological tests,
status-only assertions, no-assertion scripts and observed error-status acceptance
with severity/reason; it distinguishes "matches observed behaviour" from
"asserts intended contract" and never blocks simple legitimate tests by default.
Repair proposals that only assert an observed `4xx`/`5xx` status still receive the
explicit "observed error response" warning.

## Live-model harness (E-03)

`infrastructure/ai/live-evaluation.ts` is an explicit opt-in harness over the same
repair corpus. Callers inject a provider and model/prompt-version metadata; the
report contains per-case validity, prompt-size/estimated-input-token metrics and
aggregate accuracy, but no prompts or response bodies. It is never required for
CI (CI uses the deterministic runner) and never records secrets.

## Local product metrics (E-04)

`infrastructure/metrics/ai-loop-metrics.ts` records local count-only events
(proposal generated/applied/rejected, verification outcomes) in
`.http-forge/metrics/ai-loop.json` only when `HTTP_FORGE_AI_METRICS=1`. No request
content, headers, URLs or secrets are stored; there is no upload path. Recording
is disabled by default and assertion-repair behavior is unchanged when disabled.
Artifact-retention outcomes are recorded separately as `artifact_retained`,
`artifact_edited`, or `artifact_rejected_removed` so intentional edits are not
conflated with rejection/removal.
