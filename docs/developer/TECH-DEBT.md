# Technical Debt Log

Tracked refactors and design gaps. Not urgent; revisit deliberately.

## Core

### 1. Duplicate request pipelines: `RequestExecutor` vs `CollectionRequestExecutor`
- `RequestExecutor` is the single-request facade (`container.executeRequest`, `executeSimple`, MCP `run_request`).
- `CollectionRequestExecutor` is the multi-request adapter (folder script chains, auth inheritance, iteration data, WebSocket/Socket.IO) used by collection/suite runs.
- Both duplicate environment seeding, pre/post script orchestration, and result assembly.
- **Target:** make `CollectionRequestExecutor` delegate to a shared `IRequestPipeline`, or to `RequestExecutor` where possible.

### 2. `suite-executor.ts` still contains orchestration (~369 lines)
- Flow traversal, script execution, request execution, expression context, output formatting, and drift guard have been extracted.
- Remaining: `runIteration`, concurrency batches, result-storage setup, observer wiring, JUnit/report finalization.
- **Target:** extract `SuiteRunOrchestrator` / `SuiteRunReporter` if the file grows again.

### 3. `mcp-tool-schemas.ts` still large
- Tool names and input schemas were extracted (`mcp-tool-names.ts`, `mcp-input-schemas.ts`).
- Per-tool output/definition builders remain in the main file.
- **Target:** split by domain (execution, collection, suite, discovery, ai, docs).

### 4. `mcp-handlers/ai.ts` is one file for all AI tools
- **Target:** one handler file per tool, registered in `registry.ts` (Open/Closed).

### 5. `collection-service.ts` mixes reader/writer/importer
- Narrow `ICollectionReader`/`ICollectionLookup` exist; the facade still owns import/export/validation.
- **Target:** facade delegating to importer/exporter/validator services.

## Extension

### 6. `websocket-handler.ts` (~901 lines)
- Connection, frames, inspector, reconnect, and persistence in one handler.
- **Target:** split into connection/frame/inspector/reconnect handlers.

### 7. `test-suite-panel.ts` (~747 lines)
- UI, run orchestration, and export in one panel.
- **Target:** `suite-run-controller`, `suite-renderer`, `suite-export-controller`.

### 8. `CommandContext` is a wide bag
- Registrars receive the full container.
- **Target:** narrow per-domain contexts (e.g. `TestSuiteCommandContext`).

## Suite / Collection Drift

### 9. Auto-apply proposed suite updates
- `propose_update` / `heal_assertions` exist in core/MCP; extension commands are info stubs.
- **Target:** diff webview with per-assertion keep/replace and one-click apply.

## Fixed

### Composite runs now honor embedded suite requests (2026-12-04)
- `buildCompositeSuite` now materializes each suite's embedded request copy (`<slug>/request.json` + `scripts/pre-request.js` / `post-response.js`) into the composite request nodes.
- `SuiteRequestRunner` prefers that embedded copy over the live collection, while still resolving collection/folder auth and scripts live.
- Covered by `__tests__/composite-suite-embedded-requests.test.ts` and `__tests__/suite-executor-observer.test.ts`.

> Note: legacy `SuiteRequestNode.preRequestScript` / `postResponseScript` fields no longer exist in the model — `migrateLegacyNodeScripts` converts them into adjacent `script` nodes on load. This is not debt; it is the supported migration path.
