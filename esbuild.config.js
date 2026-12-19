const esbuild = require('esbuild');

const production = process.argv.includes('--production');
const fs = require('fs');
const path = require('path');

// Dependencies that must stay as runtime require()/import() calls instead of
// being inlined into the bundle. They are only needed by the Postman script
// sandbox (module-loader shims, already lazy-loaded) and OpenAPI import/export,
// so bundling them bloat every consumer's startup for functionality they may
// never touch. All are real dependencies installed with the package.
const external = [
  'vm2',
  'lodash',
  'moment',
  'ajv',
  'tv4',
  'uuid',
  'yaml',
  '@apidevtools/json-schema-ref-parser',
  // TypeScript compiler — used by API discovery source analysis. Heavy
  // (~8 MB), kept out of the bundle (700 KB budget); loaded at runtime only
  // when a discovery provider actually parses TS sources.
  'typescript',
  // java-parser — used by Spring API discovery. Heavy (~4 MB), kept out of
  // the bundle; imported() lazily only when the Spring provider runs.
  'java-parser',
  // ws — WebSocket client. Loaded lazily only when a WebSocket request runs.
  'ws',
  // socket.io-client — Socket.IO transport. Loaded lazily only when a Socket.IO
  // request runs.
  'socket.io-client',
];

// Max allowed minified bundle size (bytes). Guards against silent bloat — the
// measured externalized baseline is ~545 KB, so 700 KB leaves ~28% headroom.
// Raised to 725 KB (2026-08) for the deliberate Phase 3 additions: deterministic
// review engine (Layer 7), auth/validation discovery backfill, release-notes
// docs byproduct, and the review_suite MCP tool (~16 KB minified).
// Raised to 735 KB (2026-08) for the deliberate Phase 4 / Layer 8 addition:
// the API Architect (intent → OpenAPI → collection + suite + flow + docs)
// service and its MCP design_api_from_intent tool (~4 KB minified).
// Raised to 740 KB (2026-10) for deliberate lazy collection loading:
// light startup (metadata-only loadAllLight), on-demand loadRequestDetail,
// save-path hydration guards, and execution/AI hydration call sites (~3 KB
// minified). Runtime memory/IO win outweighs the small bundle growth.
// Raised to 748 KB (2026-10) for the deliberate QA mode addition: the
// discover → generate → run → report orchestrator (qa-service), table
// renderer, and report types (~7 KB minified, all stage logic reused).
// Raised to 750 KB (2026-10) for the QA MCP surface + AI assertion pass:
// qa_api schema/handler, registry wiring, and suggestAssertions reuse.
// Raised to 755 KB (2026-10) for deliberate secret-provider hardening:
// SDK client reuse, transport timeouts, module-path refresh, opaque secret
// values, and exact-value redaction across history and result persistence.
// Raised to 756 KB (2026-10) for configurable AWS shared-config profile
// selection in the secrets resolver.
// Raised to 764 KB (2026-10) for Phase 1 WebSocket support: the Node ws
// adapter, WebSocket request config types, and persistence/guards (~4 KB
// minified; ws itself remains external and is imported lazily).
// +2 KB for automatic .http-forge workspace template files
// +2 KB for script variable-scope snapshots (collection/local writes surfaced to preview + hover)
// +1 KB for execution-time external script/block materialization in multi-suite runs
// (keeps suite loading lazy while still resolving per-suite files for composite runs).
// Raised to 802 KB (2026-11) for suite correctness fixes: collection version pin
// persistence, folder-suite markdown lookup, request-node pre-script application,
// and external-content ref normalization/sanitization (~1 KB minified).
// Raised to 805 KB (2026-11) for the core suite engine unification: run
// observer/progress events, abort/cookie/data-row ports, request resolver for
// embedded suite requests, and pm.setNextRequest flow control (~2.5 KB minified).
// Raised to 810 KB (2026-12) for the fourth `warned` run status: pm.test.warn,
// assertion status helpers, manifest/request warnings, and warned sections in
// HTML/markdown reports (~2.7 KB minified).
// Raised to 825 KB (2026-12) for the source-agnostic API inventory P0 slice:
// inventory service/adapters (source code, collection, OpenAPI, HAR, cURL,
// manual) and the static collection docs generator (~4 KB minified).
// Raised to 835 KB (2026-12) for the AI proposal seam: proposal service,
// deterministic validators (OpenAPI/suite/assertions/environment/docs/request),
// and assertion gating in collection enhancement (~10 KB minified).
// Raised to 840 KB (2026-12) for the AI assertion-repair proposal and the
// optional validated draft in heal_assertions (~4 KB minified).
// Raised to 845 KB (2026-12) for OS trust-store parity: appending a user CA
// (`HTTP_FORGE_CA_CERT` / `caPath`) to Node's bundled roots so corporate TLS
// inspection works on Windows (~1 KB minified).
// Raised to 846 KB (2026-12) for the folder-hook run-scope runner: hooks are
// executed by the suite runner once per run (nested folder scopes, teardown in
// a finally) instead of being emitted into composite plans (~0.5 KB minified).
// Raised to 847 KB (2026-12) for host console routing: run options accept an
// injected `consoleService` so CLI/MCP hosts render ModuleLoader diagnostics in
// their HTTP Forge console instead of the terminal (~0.2 KB minified).
// Raised to 866 KB (2026-12) for the AI feature-parity pass: workspace skills
// in the shared knowledge context, fully-applicable structural suggestions
// (move/merge/reorder/duplicate/remove), the shared mock-server module
// (collection/AI/OpenAPI routes), coverage report + trend + HTML export, and
// HAR response-sample assertion generation (~19 KB minified).
// Raised to 874 KB (2026-12) for HAR capture matching/import: API-only
// resource classification, existing-request template matching, host-matching
// environment resolution/creation, and history recording (~7 KB minified).
// Raised to 894 KB (2026-12) for the approved assertion repair and safe
// verification MCP path, proposal state, and bounded diagnostics (~6 KB).
// Raised to 897 KB (2026-12) for optional value-safe run-diagnosis narratives.
// Raised to 900 KB (2026-12) for shared diagnosis and MCP protocol negotiation.
// Raised to 904 KB (2026-12) for diagnosis paging and bounded MCP run waiting.
// Raised to 912 KB (2026-12) for persisted run comparison and structured MCP errors.
// Raised to 920 KB (2026-12) for shared prompt-boundary redaction and deterministic assertion-repair fallback.
// Raised to 930 KB (2026-12) for MCP mutation previews/audit and the shared additive result envelope.
// Raised to 970 KB (2026-12) for the remaining agent-native backlog: boundary redaction/budgets,
// output schemas/profiles/resources/prompts, run history/baselines, contract validation and evaluation.
// Raised to 980 KB (2026-12) for A-07 cascade grouping and the C-04 shared proposal registry.
const SIZE_BUDGET_BYTES = 980 * 1024;

async function build() {
  const commonConfig = {
    entryPoints: ['src/index.ts'],
    bundle: true,
    platform: 'node',
    target: 'node18',
    external,
    sourcemap: !production,
    minify: production,
    minifyWhitespace: production,
    minifyIdentifiers: production,
    minifySyntax: production,
    treeShaking: true,
    legalComments: 'none',
    logLevel: 'info',
  };

  try {
    // Build CommonJS
    await esbuild.build({
      ...commonConfig,
      format: 'cjs',
      outfile: 'dist/index.js',
    });

    // Build ESM
    await esbuild.build({
      ...commonConfig,
      format: 'esm',
      outfile: 'dist/index.mjs',
    });

    console.log('✓ Build complete');

    // Ship workspace template files (kept out of the JS bundle) so
    // ensureForgeWorkspaceFiles() can create them without bloating bundle size.
    const templateSrc = path.join(__dirname, 'src', 'infrastructure', 'collection', 'templates');
    const templateDest = path.join(__dirname, 'dist', 'templates');
    if (fs.existsSync(templateSrc)) {
      fs.mkdirSync(templateDest, { recursive: true });
      // Copy top-level template files
      for (const entry of fs.readdirSync(templateSrc, { withFileTypes: true })) {
        if (entry.isFile()) {
          fs.copyFileSync(path.join(templateSrc, entry.name), path.join(templateDest, entry.name));
        } else if (entry.isDirectory()) {
          // Copy subdirectories (e.g., skills/)
          const srcSub = path.join(templateSrc, entry.name);
          const destSub = path.join(templateDest, entry.name);
          fs.mkdirSync(destSub, { recursive: true });
          for (const sub of fs.readdirSync(srcSub)) {
            fs.copyFileSync(path.join(srcSub, sub), path.join(destSub, sub));
          }
        }
      }
    }

    if (production) {
      const fs = require('fs');
      let overBudget = false;
      for (const file of ['dist/index.js', 'dist/index.mjs']) {
        const bytes = fs.statSync(file).size;
        const kb = (bytes / 1024).toFixed(1);
        const ok = bytes <= SIZE_BUDGET_BYTES;
        console.log(`  ${ok ? '✓' : '✗'} ${file}  ${kb} KB ${ok ? '' : `(budget ${(SIZE_BUDGET_BYTES / 1024).toFixed(0)} KB exceeded)`}`);
        if (!ok) overBudget = true;
      }
      if (overBudget) {
        throw new Error(`Bundle exceeds size budget of ${(SIZE_BUDGET_BYTES / 1024).toFixed(0)} KB`);
      }
    }

    // Generate TypeScript declarations using tsc
    const { execSync } = require('child_process');
    console.log('Generating TypeScript declarations...');
    execSync('tsc --emitDeclarationOnly --outDir dist', { stdio: 'inherit' });
    console.log('✓ TypeScript declarations generated');
    
  } catch (error) {
    console.error('Build failed:', error);
    process.exit(1);
  }
}

build();
