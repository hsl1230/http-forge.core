<!-- http-forge-agents-md-version: {{VERSION}} -->
# HTTP Forge — AI Agent Guide

This folder is the **HTTP Forge workspace root**. Do not create a nested `.http-forge/`.

> **Copilot tip:** Add `See .http-forge/AGENTS.md for the HTTP Forge AI guide.` to `.github/copilot-instructions.md`.
> **Refresh:** `http-forge refresh-agents-md --apply` (backs up to `AGENTS.md.bak`).

---

## Contents

- [Quick Reference](#quick-reference) — commands, paths, syntax, globals
- [Decision Tree](#decision-tree) — CLI vs MCP routing
- [Workflow](#workflow-design--discover--generate--edit--run--report--fix)
- [Folder Structure](#folder-structure)
- [Business Knowledge](#business-knowledge-httpforgeknowledge) / [Same-Workspace Code and Docs](#same-workspace-code-and-docs--read-before-generating)
- [AI Skills](#ai-skills-httpforgeskills) / [Workspace AI Context](#workspace-ai-context-llmstxt)
- [JSON Schemas](#json-schemas)
- [Authoring by Direct File Editing](#authoring-by-direct-file-editing)
- [Test Generation Best Practices](#test-generation-best-practices)
- [AI Test Generation](#ai-test-generation)
- [Scripts & Assertions](#scripts--assertions)
- [Recipes](#recipes-step-by-step)
- [How AI Should Run Tests](#how-ai-should-run-tests)
- [Debugging Scripts](#debugging-scripts)
- [Documentation](#documentation)

---

## Quick Reference

### Most-used commands
```
http-forge run collection <name> --env <env> --agent   # redacted, bounded JSON envelope + next steps
http-forge run suite <name> --agent
http-forge run request <name> --collection <ref> --agent
# Agents: prefer --agent over --json on every machine-readable command (env, list, check, generate ...):
# it adds the status/nextActions envelope, and only --agent redacts and bounds non-run output.
http-forge discover --path <project> --output json
http-forge generate-suite --path <project> --collection <ref> [--run]
http-forge architect "intent" --apply
http-forge qa --path <project> --collection <ref> --base-url <url>
http-forge drift --path <project>              # exits 3 when the project changed since the last scan
http-forge skills list                         # workspace skills (.http-forge/skills)
http-forge proposals list --state pending --agent   # review recorded proposals
http-forge mock --collection <ref> --port 3001
```

### Key paths
```
assets/collections/{slug}/request.json     — request definition
assets/collections/{slug}/scripts/*.js    — pre-request / post-response scripts
assets/environments/{env}.json             — environment variables
assets/suites/{suite-id}/suite.json        — test suite
assets/suites/{suite-id}/scripts/*.js      — external suite scripts
assets/suites/{suite-id}/blocks/*.block.json — external suite blocks
.http-forge/knowledge/**/*.md             — business context for AI
.http-forge/skills/**/*.md                — reusable AI skills (injected into prompts)
```

### Template syntax
```
{{variableName}}                    — variable
{{variable | upper | trim}}         — filter chain
{{$guid}} / {{$timestamp}}          — dynamic variable
{{variable | date:'YYYY-MM-DD'}}    — filter with argument
```

### Script globals
`pm` (also `ctx`, `hf`), `request`, `response`, `responseBody`, `tests`, `postman`, `CryptoJS`, `moment`, `_` (lodash), `querystring`, `require`, `console`, `Buffer`, `URL`, `atob`/`btoa`

---

## Decision Tree

| Task | Approach |
|---|---|
| Discover structure | Read JSON files directly (zero token cost) |
| Execute request/collection/suite | CLI if installed (`http-forge run ...`), else MCP (`run_request`, etc.) |
| Short run with optional wait | MCP run tool with `waitMs` (server cap 10,000 ms); timeout returns a `runId` |
| Async/long-running execution | MCP with `async: true`, poll `get_run_status` |
| Diagnose failures / suggest assertions | MCP `explain_failure`, `suggest_assertions` |
| Design new API from intent | CLI `http-forge architect` or MCP `design_api_from_intent` |
| Verify existing backend E2E | CLI `http-forge qa` or MCP `qa_api` |
| Discover endpoints from source | CLI `http-forge discover` or MCP `create_request_from_endpoint` |
| Improve collection structure | MCP `suggest_structural_improvements` then `apply_structural_improvements` |
| Mock an API locally | CLI `http-forge mock --collection <ref>` or `--spec`/`--intent` |

**Rule:** Never use MCP/CLI to discover structure — read the JSON files directly.

---

## Workflow: Design → Discover → Generate → Edit → Run → Report → Fix

1. **Design** — create API manually or from intent: `http-forge architect "..." --apply` / MCP `design_api_from_intent`
2. **Discover** — scan backend source: `http-forge discover --path <project>` / MCP `create_request_from_endpoint`
3. **Generate** — endpoints → requests/suites/flows: `http-forge generate-suite --path <project> --collection <ref>` / MCP `generate_test_suite`
4. **Edit** — refine requests, bodies, assertions, environments (direct file edit, zero token cost)
5. **Run** — execute: `http-forge run collection <name> --env <env> --agent` / MCP `run_collection`
6. **Report** — inspect results: `--include report` (HTML) / MCP `get_run_summary`, `explain_failure`
7. **Fix** — heal assertions (`heal_assertions`), regenerate stale suites (`propose_update`), re-run

---

## Folder Structure

```
assets/
  collections/{slug}/
    collection.json          (id, name, variables, auth, order)
    scripts/                 (pre-request.js, post-response.js)
    {folder-slug}/
      folder.json
      {request-slug}/
        request.json         (method, url, headers, auth, body, scripts…)
        body.json / body.txt / body.graphql
        doc.md               (business docs, fed to AI)
        scripts/             (pre-request.js, post-response.js)
  environments/
    _global.json             (global vars + defaultHeaders)
    {env}.json               (per-env vars)
    {env}.local.json         (gitignored overrides)
  suites/
    {suite-id}/
      suite.json             (test suite with control-flow nodes)
      scripts/*.js           (external script nodes, optional)
      blocks/*.block.json    (external block nodes, optional)
    {folder-name}/
      {suite-id}/
        suite.json           (nested test suite)
```

### Workspace AI files
```
.http-forge/
  AGENTS.md                 — root AI guide (this file)
  skills/*.md               — reusable AI skill prompts
  knowledge/**/*.md         — business context for AI
llms.txt (workspace root)   — concise AI context entry point
```

### Test suite storage
- Suites persist as `{suite-id}/suite.json`; a directory containing `suite.json`
  is a suite, not a folder.
- Legacy flat `{suite-id}.suite.json` files still load and migrate to the new
  directory format on the next save.
- Script and block nodes may be **inline** or **external**:
  - Inline: content lives in `suite.json` (`script`, `nodes`).
  - External: `storage: "external"` + `scriptRef`/`blockRef`; content lives in
    `scripts/{name}.js` or `blocks/{name}.block.json` beside `suite.json`.
  - `scriptRef` resolves `setup`, `setup.js`, and `scripts/setup.js` to
    `scripts/setup.js`.
- External content is read lazily (expand/edit/execute). Saving a suite or an
  external block writes nested external scripts/blocks and clears inline content.
  Existing external script files are the source of truth and are never
  overwritten by stale inline-library copies.
- Request nodes reference a collection request. Per-request scripts live in the
  request's own `scripts/` (collection request or suite request copy); request
  nodes do not support `preRequestScript`/`postResponseScript`. Use a `script`
  node with `phase: "pre"` or `phase: "post"` for suite-level setup/teardown or
  variable capture.
- Do not edit generated run history/results; they live under `.http-forge/.cache/`.

---

## Test Suite Folders

Test suites can be organized into nested folders under `assets/suites/`. Each subdirectory becomes a folder in the tree view.

- **Create folder**: right-click in tree view → "New Folder", or use the title bar button
- **Rename folder**: right-click folder → "Rename Folder"
- **Delete folder**: right-click folder → "Delete Folder" (move suites to parent or delete all)
- **Move suites/folders**: drag and drop in the tree view
- **Multi-select run**: Ctrl+click to select multiple suites, then right-click → "Run Selected Test Suites"
- **Run all in folder**: right-click a folder → "Run All Suites in Folder"
- Empty folders are preserved on disk (not auto-deleted)

Folders are derived from the directory structure on disk. External changes (terminal, file explorer) are reflected automatically via recursive file watching.

## AI Skills (`.http-forge/skills/`)

Default skill prompts are installed under `.http-forge/skills/` (refreshed by `http-forge ensure-workspace --apply`). List and read them with `http-forge skills list` / `http-forge skills run <name>` or MCP `list_skills` / `get_skill`. Read the relevant skill before acting: `create-collection`, `create-test-suite`, `generate-tests`, `diagnose-failure`, `maintain-test-suite`, `safe-suite-regeneration`, `ci-setup`, `bump-collection-version`. Skills are also injected into AI prompts alongside `.http-forge/knowledge/` (README files are skipped).

## Workspace AI Context (`llms.txt`)

`llms.txt` at the workspace root is a concise AI context entry point generated from the template. It names this guide, the script API types, and key concepts; keep it in sync when workspace conventions change.

## Business Knowledge (`.http-forge/knowledge/`)

Drop markdown files into `.http-forge/knowledge/` (any depth). All `*.md` files are loaded and included in AI prompts, along with `README.md` and `AGENTS.md`. Per-request docs can live as `doc.md` next to `request.json`.

---

## Same-Workspace Code and Docs — Read Before Generating

Before generating tests, read the workspace for requirements:
1. `README.md`, `docs/**`, `openapi.*` — contracts and ACs.
2. `.http-forge/knowledge/**/*.md`, `doc.md` — Confluence exports, Jira ACs, ADRs.
3. API source code — route/controller files, DTOs, auth middleware (ground truth for paths, methods, status codes, validation rules).
4. Derive tests from what you read; name sources (file + AC id) in request descriptions.
5. When code and docs disagree, prefer implementation but flag drift to user.

---

## JSON Schemas

Every file has a `$schema` field. Schema base: `https://raw.githubusercontent.com/hsl1230/http-forge/main/resources/`
Files: `collection.schema.json`, `folder.schema.json`, `request.schema.json`, `environment.schema.json`, `global-environment.schema.json`, `suite.schema.json`

---

## Authoring by Direct File Editing

- **Create request:** create dir `assets/collections/{slug}/{folder}/{request}/`, write `request.json`, add slug to parent `order`.
- **Edit request:** read `request.json`, modify, write back. Variables: `{{name}}`. Filters: `{{value | upper}}`.
- **Bulk update:** find-and-replace across `assets/collections/`.
- **Environment:** edit `assets/environments/{env}.json`.
- **Suite:** write/edit `assets/suites/{suite-id}/suite.json` (nodes: request, block, if/elseif/else, for, while, switch, script). External scripts/blocks live in `scripts/` and `blocks/` beside `suite.json`; keep `scriptRef`/`blockRef` and `storage: "external"` in the node.

---

## Test Generation Best Practices

### Collection requests (smoke)
- 1-2 assertions: status code + schema shape. Keep bodies minimal.
- Assert status first, then Content-Type, then top-level fields. No volatile fields (timestamps, IDs).

### Test suites (integration/E2E/acceptance/regression)
- Suites reference requests by `collectionId` + `requestId` (no duplication).
- **Integration/E2E (CRUD):** request nodes in sequence, pass IDs via `pm.variables`/`pm.environment`, always cleanup + verify 404.
- **Acceptance:** one request node per AC, full assertions on status/body/error shapes, AC ID in test name.
- **Regression:** block/if nodes gating by env/flag; for/while for pagination.
- **Sanity:** minimal status + Content-Type, health-check endpoints, <1s.
- **Data-driven:** iterations + CSV/JSON data file; read via `pm.iterationData.toObject()`.

### Assertion depth
- Collection request: status + top-level schema.
- Suite node: full AC verification (field values, error messages, headers).
- Use `pm.response.to.have.jsonSchema(...)` for contract checks.

### Naming & traceability
- Requests: `GET /users/:id`. Suite nodes: `1. Create user`, `2. Get user`.
- Store AC IDs in `description` or `doc.md`. Mark generated suites with `ai_generated: true` + `derived_from`.

---

## AI Test Generation

### Auto-inferable (do not ask)
Endpoints, schemas, auth, params, env vars, base URL, business rules (from code/docs/knowledge), test data.

### Must ask user
Test types, ACs (if not in code), edge-case scope, target environment, auth credentials, CI/CD context, iteration data file, scope (all or subset).

### Prompt template
```
Generate tests for [endpoint or "all discovered endpoints"].
Infer from code/docs: endpoints, schemas, auth, business context.
Confirm: 1) test types  2) environment  3) auth  4) edge cases  5) ACs  6) data file
Constraints: collection requests = smoke only; suites = full AC verification; mark ai_generated: true; use pm.* API only
```

---

## Scripts & Assertions

### Template
```javascript
pm.test('Status is 200', () => pm.response.to.have.status(200));
pm.test('Content-Type is JSON', () => pm.response.to.have.header('Content-Type', /application\/json/));
pm.test('Has required fields', () => {
  const json = pm.response.json();
  pm.expect(json).to.have.property('id');
  pm.expect(json).to.have.property('name');
});
```

### Expect chain reference
- `pm.response.to.have.status(code)` — HTTP status
- `pm.response.to.have.header(name, value?)` — header exists/equals
- `pm.response.to.have.body(value?)` / `.jsonBody(value?)` / `.jsonSchema(schema)`
- `pm.response.to.be.ok / .success / .error / .clientError / .serverError`
- `pm.expect(v).to.equal(x)` / `.eql(x)` / `.have.property(n, v?)` / `.have.jsonSchema(s)`
- `pm.expect(v).to.be.ok / .true / .false / .null / .empty` / `.to.not...`
- `pm.response.responseTime` (ms), `.json()`, `.text()`, `.getHeader(name)`
- `pm.response.cookies.get(name)` / `.one(name)` / `.has(name)` / `.toObject()`
- `pm.execution.setNextRequest(name)` / `.skipRequest()` / `.runRequest(target, cb?)`
- `pm.visualizer.set(template, data)` / `.clear()`
- `pm.test(name, fn)` / `.skip()` / `.fail()` / `.warn()` / `.index()`
  - `.warn()` records a warning that appears in reports but never fails the request; a thrown callback becomes the warning detail.
- `pm.setNextRequest(name)` (top-level alias)

### Auth & variables
- `pm.environment.get/set/has/unset/clear/toObject/replaceIn`
- `pm.globals.*`, `pm.collectionVariables.*`, `pm.variables.*` (merged), `pm.iterationData`
- `pm.cookies.get/set/has/list/toObject/jar`
- `pm.request` (method, url, body, headers), `pm.response` (code, status, body, headers, cookies, responseTime)
- Legacy: `postman.setGlobalVariable()`, `postman.setEnvironmentVariable()`, `postman.getResponseHeader()`

---

## Recipes (step-by-step)

### Generate a collection from an OpenAPI spec
1. `http-forge import openapi spec.yaml --collection "My API"` (or MCP `scaffold_collection_from_openapi`)
2. Review generated requests in `assets/collections/{slug}/`
3. Run: `http-forge run collection "My API" --env dev --agent`

### Generate tests for a discovered backend
1. `http-forge discover --path ./backend --output json` (see endpoints)
2. `http-forge qa --path ./backend --collection "My API" --base-url http://localhost:3000` (one-shot: discover → generate → run → report)
3. Or step by step: `http-forge generate-suite --path ./backend --collection "My API" --run`
4. Review generated suites in `assets/suites/`, refine assertions

### Generate a collection from natural language (AI)
1. MCP: `design_api_from_intent(intent: "I need a shopping cart with products and checkout")`
2. Review the designed OpenAPI spec + collection + suite
3. Pass `apply: true` to persist the suite and byproducts
4. Or CLI: `http-forge architect "I need a shopping cart" --apply`

### Create an environment
1. Create `assets/environments/dev.json` with `{ "name": "dev", "variables": { "baseUrl": "http://localhost:3000" } }`
2. Or use MCP: `create_environment(name: "dev")` then `set_environment_variable`
3. Use `{{baseUrl}}` in requests; reference with `--env dev`

### Write assertions for a request
1. Use MCP `suggest_assertions(collection, request)` for AI-generated assertions
2. Or write manually in `post-response.js`:
```javascript
pm.test('Status is 200', () => pm.response.to.have.status(200));
pm.test('Has id', () => pm.expect(pm.response.json()).to.have.property('id'));
```
3. Use `pm.response.json()` to parse, `pm.expect().to.equal()` for values

### Fix a failing request
1. Run: `http-forge run request <name> --collection <ref> --agent`
2. Check status, headers, body in output
3. MCP: `explain_failure` for AI root-cause analysis
4. MCP: `heal_assertions` to auto-fix broken assertions
5. Fix and re-run

### Generate a test suite from discovered endpoints
1. `http-forge generate-suite --path ./backend --collection "My API"`
2. Review `assets/suites/{suite-id}/suite.json` (and any `scripts/`/`blocks/`)
3. Run: `http-forge run suite <name> --agent`
4. Add assertions to request `post-response.js` files

---

## How AI Should Run Tests

### Decision: CLI vs MCP

| Situation | Use |
|---|---|
| CLI installed + shell access allowed by the user | CLI (lower token cost) |
| No CLI or no shell | MCP tools |
| Short run with optional wait | MCP run tool with `waitMs` (server cap 10,000 ms); timeout returns a `runId` |
| Async / long-running | MCP with `async: true`, poll `get_run_status` |
| Failure diagnosis / assertions | MCP `explain_failure`, `suggest_assertions` |

**Rule:** Never use MCP/CLI to discover structure — read JSON files directly.

### CLI commands
See Quick Reference above for the full list. Add `--include report` for HTML report. Add `--exit-code` for CI.

### MCP tools
- **Execution:** `run_request`, `run_folder`, `run_collection`, `run_suite` (use `waitMs` for bounded waiting or `async: true` for immediate return)
- **Polling:** `get_run_status`, `get_run_summary`, `get_failed_requests`, `get_request_result`, `cancel_run`
- **Analysis:** `explain_failure`, `suggest_assertions`, `analyze_coverage`, `ai_analyze_coverage`
- **Discovery:** `create_request_from_endpoint`, `generate_test_suite`, `suggest_workflow`, `generate_workflow`, `check_drift`, `propose_update`
- **QA:** `qa_api`
- **Design:** `design_api_from_intent`
- **Skills & structure:** `list_skills`, `get_skill`, `suggest_structural_improvements`, `apply_structural_improvements`
- **Management:** `list_collections`, `list_requests`, `get_request`, `create_request`, `update_request`, `create_suite`, `add_suite_requests`

### MCP write safety
- **Profiles:** the server exposes only the tools of `mcp.toolProfile` (default `execution`: read, run, diagnose; no writes). Write tools appear only under `author`, `maintain` or `full`; calling a tool outside the profile returns `FORBIDDEN`. Do not ask to widen the profile to get around a refusal — report it to the user.
- **Previews:** call a write tool with `dryRun: true` first, show the user the diff, then repeat the call with the returned `previewHash`. A missing hash returns `NEEDS_APPROVAL`; a stale hash (the target changed since the preview) is rejected — preview again. Deletes also need `confirm: true`.
- **Proposals:** `propose_update` and similar tools only record proposals; a human applies or rejects them. Humans can review them with `http-forge proposals list|get|reject`; a structural improvement is applied only through `http-forge proposals apply <id> --dry-run` and then `--preview-hash <hash>`, never by editing the proposal file.
- **Bounded results:** large results come back with `truncated: true` and a `nextActions` hint; follow it (for example `detail: "summary"`) instead of retrying the same call.
- **Shell access:** if you can run the CLI or edit files, you are outside these MCP safeguards. Only do so when the user has allowed shell access, and still show the change before writing.

### Reports
- CLI: `--include report` (HTML) or `--reporter junit` (JUnit XML)
- MCP: pass `include: ["report"]`, open `report.uri`

---

## Documentation

Key docs: https://github.com/hsl1230/http-forge/tree/main/docs/user-guide
Script API types: `.http-forge/assets/http-forge-globals.d.ts`

