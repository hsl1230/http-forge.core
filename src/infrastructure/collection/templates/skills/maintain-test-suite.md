---
name: maintain-test-suite
description: Maintain, drift-check, and regenerate test suites safely when collections change
triggers: ["maintain test suite", "suite drift", "check drift", "propose update", "collection changed", "suite stale", "regenerate suite"]
---

# Maintain Test Suite Skill

Keep test suites aligned with their collections and detect drift early.

## When to Use
- A collection request changed, was renamed, or removed.
- `check_drift` reports stale suites.
- You are regenerating suites after an API change.
- Assertions started failing after a backend update.

## Drift Detection
- Suites may pin `collectionVersions` (collectionId -> version) for drift detection.
- Collections expose a `version` field in `collection.json`.
- When versions differ, the runner logs a stale-suite warning.

## Workflow
1. **Detect**: run `http-forge drift --path <root>` (exit 3 means stale, not an error) or MCP `check_drift`.
2. **Scope**: identify affected suites via `derived_from` endpoint ids.
3. **Propose**: run MCP `propose_update` to generate merged content (user-override-preserving merge).
4. **Review**: confirm hand-edited assertions survive (`drift-engine` 3-way merge).
5. **Apply**: persist non-conflicting proposals via `apply:true`; resolve conflicts manually.
6. **Re-run**: execute affected suites and fix remaining failures.

## Safe Editing Rules
- Never rename `collectionId` or `requestId`; add new requests instead of renaming.
- Prefer schema/field assertions over exact payload assertions.
- Mark generated suites with `ai_generated: true` and `derived_from`.
- Keep suite `collectionVersions` updated after intentional collection changes.

## Common Pitfalls
- Editing suite-local per-request overrides has no effect (runner ignores them); use `script` nodes (`phase: "pre"`/`"post"`) instead.
- Removing a collection request breaks any suite referencing it; deprecate via `enabled: false` first.
