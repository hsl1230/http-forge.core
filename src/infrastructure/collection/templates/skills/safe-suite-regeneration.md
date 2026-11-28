---
name: safe-suite-regeneration
description: Regenerate suites from changed collections while preserving hand-edited assertions
triggers: ["regenerate suite", "safe regeneration", "propose update", "merge suite", "apply regenerated"]
---

# Safe Suite Regeneration Skill

Regenerate suites after collection/API changes without losing manual edits.

## Workflow
1. Run MCP `check_drift` to identify stale suites.
2. Run MCP `propose_update` (apply:false) to get proposals with conflict flags.
3. Review each proposal: confirm 3-way merge preserved hand-edited assertions.
4. For non-conflicting proposals, run with `apply:true` to compute merged content.
5. Resolve conflicting proposals manually, then save via `TestSuiteService.saveSuiteToDisk`.
6. Re-run affected suites and fix failures.

## Guardrails
- Never overwrite a suite without reviewing the diff.
- Keep `ai_generated` and `derived_from` fields intact.
- Preserve any `collectionVersions` pins and update them if the collection version changed.
- If an assertion was intentionally relaxed (dev environment weaker responses), re-apply the relaxation after regeneration.
