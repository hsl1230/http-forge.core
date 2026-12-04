# Technical Debt Log

Tracked refactors and design gaps. Not urgent; revisit deliberately.

## Core

### 1. Duplicate request pipelines: `RequestExecutor` vs `CollectionRequestExecutor`
- `RequestExecutor` is the single-request facade (`container.executeRequest`, `executeSimple`, MCP `run_request`).
- `CollectionRequestExecutor` is the multi-request adapter (folder script chains, auth inheritance, iteration data, WebSocket/Socket.IO) used by collection/suite runs.
- Both duplicate environment seeding, pre/post script orchestration, and result assembly.
- **Target:** make `CollectionRequestExecutor` delegate to a shared `IRequestPipeline`, or to `RequestExecutor` where possible.
- **Status:** resolved — `RequestExecutor` now delegates to `CollectionRequestExecutor` (see Fixed). Transitional coupling tracked as item #10.

### 2. `suite-executor.ts` still contains orchestration (~369 lines)
- Flow traversal, script execution, request execution, expression context, output formatting, and drift guard have been extracted.
- Remaining: `runIteration`, concurrency batches, result-storage setup, observer wiring, JUnit/report finalization.
- **Target:** extract `SuiteRunOrchestrator` / `SuiteRunReporter` if the file grows again.
- **Status:** resolved — batch loop, abort wiring, finalization, JUnit generation, and observer finish moved to `suite-run-orchestrator.ts`. Covered by `__tests__/suite-execution-e2e.test.ts`.

### 3. `mcp-tool-schemas.ts` still large
- Tool names and input schemas were extracted (`mcp-tool-names.ts`, `mcp-input-schemas.ts`).
- Per-tool output/definition builders remain in the main file.
- **Target:** split by domain (execution, collection, suite, discovery, ai, docs).
- **Status:** partially resolved — AI-native tool definitions extracted into `mcp-ai-tool-schemas.ts` (buildAiTools). Remaining domains can follow the same pattern. Covered by `__tests__/mcp-tool-contract.test.ts`.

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

## Core (continued)

### 10. `RequestExecutor` internally constructs `CollectionRequestExecutor`
- After consolidating debt #1, `RequestExecutor.execute` builds an in-memory `IEnvironmentConfigService` adapter and a `RequestPreparer` and calls `new CollectionRequestExecutor(...)` directly, because `RequestExecutor` owns a legacy `ForgeEnv` rather than container-provided services.
- **Target:** retire `RequestExecutor`/`ForgeContainer` in favour of `ServiceContainer` + `CollectionRequestExecutor`, or inject a factory via the constructor, so the legacy facade no longer news up its replacement.

## Fixed

### Request pipeline consolidation (2026-12-04)
- `RequestExecutor.execute` now delegates to `CollectionRequestExecutor` (single canonical pipeline). `CollectionRequestExecutor` captures and returns `preScriptResult`/`postScriptResult`; `RequestExecutor` maps them back to `ScriptResult`.
- Post-response order is now Postman-correct (request → folder → collection) in both paths; the prior collection → folder → request order is gone.
- Covered by `__tests__/request-pipeline-parity.test.ts`.

### Composite runs now honor embedded suite requests (2026-12-04)
- `buildCompositeSuite` now materializes each suite's embedded request copy (`<slug>/request.json` + `scripts/pre-request.js` / `post-response.js`) into the composite request nodes.
- `SuiteRequestRunner` prefers that embedded copy over the live collection, while still resolving collection/folder auth and scripts live.
- Covered by `__tests__/composite-suite-embedded-requests.test.ts` and `__tests__/suite-executor-observer.test.ts`.

> Note: legacy `SuiteRequestNode.preRequestScript` / `postResponseScript` fields no longer exist in the model — `migrateLegacyNodeScripts` converts them into adjacent `script` nodes on load. This is not debt; it is the supported migration path.
