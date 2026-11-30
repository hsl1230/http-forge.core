---
name: bump-collection-version
description: Bump a collection version and update suite pins without breaking drift detection
triggers: ["bump collection version", "collection version", "pin suite", "update collection version"]
---

# Bump Collection Version Skill

Intentionally version a collection change and keep suites in sync.

## Steps
1. Edit `assets/collections/{slug}/collection.json`: increment `version`.
2. Find suites referencing this collection (search `collectionVersions` or request `collectionId`).
3. Update each suite's `collectionVersions[collectionId]` to the new version.
4. Run `http-forge drift --path <root>` (or MCP `check_drift`) to confirm no stale warnings.
5. Re-run affected suites.

## Rules
- Never bump version for cosmetic edits; bump only for contract/behavior changes.
- Always update pins in the same change to avoid false drift warnings.
- If a suite cannot be updated, leave it unpinned (no `collectionVersions` entry) rather than pinning a stale version.
