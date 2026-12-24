# Agent Surfaces vs. Direct File Editing

HTTP Forge collections, requests, suites and environments are stored as files.
AI agents can read and edit those files directly, and Git provides diff review,
history and rollback. This raises a reasonable question: why do the MCP and CLI
surfaces exist, and why do the ten agent-native design principles matter?

The short answer: **files are the source of truth, Git is the review and
rollback mechanism, and MCP/CLI are the execution, validation, evidence and
authorization layer.** These are different responsibilities.

## What direct file editing is good at

- Editing collection, request, suite and environment JSON/Markdown files.
- Reviewing changes with `git diff` and rolling back with Git.
- Bulk refactors, cross-file search/replace and structural changes.
- Deterministic imports or edits whose result can be fully understood from the
  file diff.

For these cases, direct file editing is often faster and simpler than calling a
tool. The MCP `execution-only` mode deliberately removes management and
discovery tools for this reason: an agent with filesystem access can manage
collections by editing files, so only execution and result tools remain.

## What direct file editing does not provide

| Capability | Why it needs MCP/CLI |
|---|---|
| Executing requests or suites | The running engine, HTTP transport, script execution, variable resolution and result persistence are not in the collection files. |
| Run results and evidence | Results, reports, history, failed assertions and diagnostics live outside the saved collection. |
| Schema and referential integrity | Suite nodes reference collections/requests; IDs, paths, ordering and generated metadata can be corrupted by a hand edit. |
| Environments and secrets | Secret providers, session overrides, cookie jars and runtime variables are not file content and must not cross the model boundary. |
| Bounded, redacted output | Passing raw request/response data to a model can leak tokens, cookies and bodies or exceed its context window. |
| Approval of non-deterministic work | AI-generated designs and proposals cannot be reliably regenerated; the preview and apply must refer to the same artifact. |
| Deterministic diagnosis and comparison | These need persisted run history, baselines and evidence classification, not just current files. |
| Concurrency and auditability | Preview-to-apply races, simultaneous edits and an audit trail cannot be enforced by Git alone. |
| Capability profiles | `read-only`, `execution-only`, tool profiles and `preview-required` are contracts about what an agent may do, not file-format concerns. |
| Local metrics | Counts and artifact retention belong behind an explicit local-only opt-in, independent of collection files. |

## Why Git review is not enough by itself

Git is a post-hoc review and rollback mechanism. The design principles focus on
the moment of execution:

- **Preview → apply races:** the workspace can change between preview and apply
  (another editor, another agent, a branch switch). A preview hash binds the
  approved result to the state/plan being applied and rejects stale applies.
- **Non-deterministic output:** an AI design or suggestion may differ when
  regenerated. Applying the reviewed artifact must not silently produce a new
  one.
- **Untracked and runtime state:** caches, reports, session variables, cookies
  and remote HTTP side effects are not covered by Git history.
- **Review may be skipped:** an agent can write files without showing a diff.
  A preview object and an explicit hash make the approval step machine-readable.
- **Atomicity and audit:** single-file storage can still involve multi-file
  updates, generated metadata and external side effects that need one
  coordinated operation.

This is why preview hashes are targeted rather than universal. Deterministic
imports and generators (`import collection`, `import env`, deterministic
`generate *` flows, `env set`) can rely on Git review and normal explicit CLI
invocation. Non-deterministic apply flows (for example `architect --apply` or
AI-assisted `suggest-env --apply`) benefit from an explicit preview hash.

## The recurring principle

The ten principles are not arguments against file editing. They define the
contract for operations that cannot be safely replaced by editing files alone:

1. Results crossing the model boundary are bounded and preserve shape.
2. Redaction happens at the boundary, never at the execution layer.
3. Writes use preview → hash → apply and reject stale changes.
4. Long-lived proposals belong in a stateful registry, not chat history.
5. Flakiness and regression claims require deterministic evidence, not model
   judgment.
6. Cascading failures are grouped by dependency and stay linked to evidence.
7. Maintenance is report-only by default; apply is explicit.
8. Tool surfaces are capabilities, trimmed by profiles and safety annotations.
9. Discovery and AI inference carry provenance and confidence; deterministic
   execution remains the source of truth.
10. Metrics stay local, opt-in and content-free.

In practice, choose the smallest surface that provides the needed guarantee:
edit files directly for deterministic, reviewable changes; use MCP/CLI for
execution, validation, evidence, redaction, approvals and runtime state.
