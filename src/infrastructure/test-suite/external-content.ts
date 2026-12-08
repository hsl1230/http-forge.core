/**
 * External content materialization for test suites.
 *
 * Suites store inline content in `suite.json`. When a script or block is
 * external the content lives beside the suite (`scripts/*.js`,
 * `blocks/*.block.json`) and must be resolved on demand. This module provides
 * the shared, on-demand resolver used by both the core executors and the
 * extension's composite-suite builder.
 */

import * as fs from 'fs';
import * as crypto from 'crypto';
import * as path from 'path';
import { loadEmbeddedRequest } from './embedded-request';
import type { TestSuite } from './interfaces';

/**
 * Resolve a suite's directory on disk (new format:
 * `<suites>/[folder/]<id>`).
 */
export function resolveSuiteDirectory(
    suitesDir: string | undefined,
    suite: Pick<TestSuite, 'id' | 'folderPath'>
): string | undefined {
    if (!suitesDir) return undefined;
    return suite.folderPath
        ? path.join(suitesDir, ...suite.folderPath.split('/'), suite.id)
        : path.join(suitesDir, suite.id);
}

/**
 * Build a stable, unique id for a virtual composite suite created from a set
 * of suites. The id is derived from the sorted suite ids so the same
 * combination always reuses the same run-history directory.
 */
export function buildCompositeSuite(
    suites: TestSuite[],
    name: string,
    suitesDir?: string
): TestSuite {
    return {
        id: buildCompositeSuiteId(suites.map((suite) => suite.id)),
        name,
        nodes: suites.map((suite) => {
            const suiteDir = suite.suiteDirOverride ?? resolveSuiteDirectory(suitesDir, suite);
            return {
                type: 'block' as const,
                name: suite.name,
                // A broken suite must not silently drop every suite after it.
                continueOnError: true,
                nodes: [
                    {
                        type: 'script' as any,
                        name: 'Isolate: reset shared state',
                        phase: 'pre' as any,
                        script: ['pm.variables.clear();', 'pm.cookies.clear();'],
                        enabled: true,
                    },
                    ...materializeEmbeddedRequests(
                        materializeExternalContent(
                            (suite.nodes ?? []) as any[],
                            suiteDir,
                            suite.scripts
                        ),
                        suiteDir
                    ),
                ],
                enabled: true,
            };
        }),
        config: {
            iterations: 1,
            delayBetweenRequests: 0,
            stopOnError: false,
            readFromSharedSession: false,
            writeToSharedSession: false,
            loadPersistedEnvironmentValues: false,
            usePersistentCookieJar: false,
        } as any,
        isTemporary: true,
        createdAt: Date.now(),
        updatedAt: Date.now(),
    };
}

export function buildCompositeSuiteId(suiteIds: readonly string[]): string {
    const sorted = [...new Set(suiteIds.map((id) => String(id).trim()).filter(Boolean))]
        .sort();
    const digest = crypto
        .createHash('sha256')
        .update(sorted.join('\u0000'))
        .digest('hex')
        .slice(0, 16);
    return `composite-${digest}`;
}

/** Drop `.`/`..` segments so a ref can never escape its `scripts/`/`blocks/` root. */
function sanitizeRefSegments(name: string): string {
    return name.split('/').filter(part => part && part !== '.' && part !== '..').join('/');
}

/** Normalize a script ref to `scripts/{name}.js`. */
export function normalizeScriptRef(ref: string): string {
    const name = sanitizeRefSegments(
        ref.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^scripts\//, '').replace(/\.js$/, '')
    );
    return name ? `scripts/${name}.js` : '';
}

/** Normalize a block ref to `blocks/{name}.block.json`. */
export function normalizeBlockRef(ref: string): string {
    const normalized = ref.replace(/\\/g, '/').replace(/^\.\//, '');
    const name = normalized.startsWith('blocks/')
        ? normalized.slice('blocks/'.length).replace(/\.block\.json$/, '')
        : normalized.replace(/\.block\.json$/, '');
    return `blocks/${sanitizeRefSegments(name)}.block.json`;
}

function isPathLikeScriptRef(ref: string): boolean {
    return ref.includes('/') || ref.includes('\\') || ref.endsWith('.js');
}

/**
 * Persist external script/block content and clear it from the inline node tree.
 *
 * - External script nodes: `node.script` (or the inline library entry) is
 *   written to `scripts/{name}.js`, then removed from the node/JSON.
 * - External block nodes: children are written to `blocks/{name}.block.json`,
 *   then removed from the node/JSON (leaving `storage` + `blockRef`).
 * - Inline nodes that previously pointed at an external file: the file content
 *   is moved back and the file/ref is deleted.
 *
 * Mutates `nodes` (and `scripts` when provided) in place.
 */
export function persistExternalContent(
    nodes: any[],
    suiteDir: string,
    scripts?: Record<string, unknown>
): void {
    const persistScripts = (list: any[]) => {
        for (const node of list || []) {
            if (node?.type === 'script') {
                const rawRef = typeof node.scriptRef === 'string' ? node.scriptRef.trim() : '';
                const explicitExternal = node.storage === 'external';
                const explicitInline = node.storage === 'inline';
                // Path-like refs are treated as external for legacy nodes that
                // predate the `storage` flag, but an explicit `inline` choice must
                // win so the switch-back moves the file content into the node.
                if (rawRef && (explicitExternal || (!explicitInline && isPathLikeScriptRef(rawRef)))) {
                    const canonical = normalizeScriptRef(rawRef);
                    const scriptPath = path.join(suiteDir, canonical);
                    fs.mkdirSync(path.dirname(scriptPath), { recursive: true });

                    let content: string | undefined;
                    if (typeof node.script === 'string') {
                        content = node.script;
                    } else if (fs.existsSync(scriptPath)) {
                        // The external file is the source of truth; never overwrite it
                        // with a stale inline-library copy. Only fall back to the
                        // library for an empty file (e.g. a freshly created one).
                        content = fs.readFileSync(scriptPath, 'utf-8');
                        if (!content) {
                            if (scripts && typeof scripts[rawRef] === 'string') {
                                content = scripts[rawRef] as string;
                            } else if (scripts && typeof scripts[canonical] === 'string') {
                                content = scripts[canonical] as string;
                            }
                        }
                    } else if (scripts && typeof scripts[rawRef] === 'string') {
                        content = scripts[rawRef] as string;
                    } else if (scripts && typeof scripts[canonical] === 'string') {
                        content = scripts[canonical] as string;
                    }
                    if (content === undefined) content = '';
                    fs.writeFileSync(scriptPath, content, 'utf-8');

                    delete node.script;
                    node.storage = 'external';
                    if (scripts) {
                        delete scripts[rawRef];
                        delete scripts[canonical];
                    }
                } else if (rawRef && (isPathLikeScriptRef(rawRef) || node.storage === 'inline')) {
                    // Switching back to inline: move file content into the node, then remove the file.
                    // Leave plain inline-library keys alone when no external file exists.
                    const canonical = normalizeScriptRef(rawRef);
                    const scriptPath = path.join(suiteDir, canonical);
                    if (fs.existsSync(scriptPath)) {
                        if (!node.script || (typeof node.script === 'string' && !node.script.trim())) {
                            try {
                                node.script = fs.readFileSync(scriptPath, 'utf-8');
                            } catch {
                                // ignore
                            }
                        }
                        fs.unlinkSync(scriptPath);
                        delete node.scriptRef;
                    } else if (isPathLikeScriptRef(rawRef) && node.script !== undefined) {
                        delete node.scriptRef;
                    }
                }
            }
            if (Array.isArray(node?.nodes)) persistScripts(node.nodes);
            if (Array.isArray(node?.then)) persistScripts(node.then);
            if (Array.isArray(node?.else)) persistScripts(node.else);
            if (Array.isArray(node?.elseif)) {
                for (const branch of node.elseif) {
                    if (Array.isArray(branch?.nodes)) persistScripts(branch.nodes);
                }
            }
            if (Array.isArray(node?.cases)) {
                for (const c of node.cases) {
                    if (Array.isArray(c?.nodes)) persistScripts(c.nodes);
                }
            }
            if (Array.isArray(node?.default)) persistScripts(node.default);
        }
    };

    const persistBlocks = (list: any[]) => {
        for (const node of list || []) {
            // `blockRef` only exists for external blocks. A missing `storage` is
            // a legacy external block; only an explicit `inline` moves it back.
            if (node?.type === 'block' && node.storage !== 'inline' && node.blockRef) {
                const blockRef = normalizeBlockRef(node.blockRef);
                node.blockRef = blockRef;
                const blockPath = path.join(suiteDir, blockRef);
                fs.mkdirSync(path.dirname(blockPath), { recursive: true });

                let blockNodes = Array.isArray(node.nodes) ? node.nodes : [];
                if (blockNodes.length === 0 && fs.existsSync(blockPath)) {
                    // Lazily-loaded content was never read; preserve the existing file.
                    try {
                        const existing = JSON.parse(fs.readFileSync(blockPath, 'utf-8'));
                        blockNodes = Array.isArray(existing.nodes) ? existing.nodes : [];
                    } catch {
                        // ignore
                    }
                }
                persistScripts(blockNodes);
                persistBlocks(blockNodes);

                fs.writeFileSync(blockPath, JSON.stringify({
                    id: node.name || 'block',
                    name: node.name || 'Block',
                    nodes: blockNodes,
                }, null, 2), 'utf-8');
                node.nodes = [];
                node.storage = 'external';
            } else if (node?.type === 'block' && node.storage === 'inline' && node.blockRef) {
                const blockRef = normalizeBlockRef(node.blockRef);
                const blockPath = path.join(suiteDir, blockRef);
                if ((!node.nodes || node.nodes.length === 0) && fs.existsSync(blockPath)) {
                    try {
                        const blockData = JSON.parse(fs.readFileSync(blockPath, 'utf-8'));
                        node.nodes = blockData.nodes || [];
                    } catch {
                        // ignore
                    }
                }
                if (fs.existsSync(blockPath)) {
                    fs.unlinkSync(blockPath);
                }
                delete node.blockRef;
            }
            if (Array.isArray(node?.nodes)) persistBlocks(node.nodes);
            if (Array.isArray(node?.then)) persistBlocks(node.then);
            if (Array.isArray(node?.else)) persistBlocks(node.else);
            if (Array.isArray(node?.elseif)) {
                for (const branch of node.elseif) {
                    if (Array.isArray(branch?.nodes)) persistBlocks(branch.nodes);
                }
            }
            if (Array.isArray(node?.cases)) {
                for (const c of node.cases) {
                    if (Array.isArray(c?.nodes)) persistBlocks(c.nodes);
                }
            }
            if (Array.isArray(node?.default)) persistBlocks(node.default);
        }
    };

    persistScripts(nodes);
    persistBlocks(nodes);
}

/**
 * Return a deep-ish copy of `nodes` with external scripts/blocks replaced by
 * their inline content. Inline nodes are left untouched. Content is read fresh
 * from disk; there is no persistent cache, so edits are always reflected.
 */
export function materializeExternalContent(
    nodes: any[],
    suiteDir: string | undefined,
    scripts?: Record<string, unknown>
): any[] {
    const walk = (list: any[]): any[] => (list || []).map(node => {
        if (!node || typeof node !== 'object') return node;
        const n: any = { ...node };

        if (n.type === 'script' && n.script === undefined && typeof n.scriptRef === 'string') {
            const ref = n.scriptRef.trim().replace(/\\/g, '/').replace(/^\.\//, '');
            const canonical = normalizeScriptRef(ref);
            const lib = scripts?.[n.scriptRef] ?? scripts?.[ref] ?? (canonical ? scripts?.[canonical] : undefined);
            if (typeof lib === 'string') {
                n.script = lib;
            } else if (suiteDir) {
                const name = ref.replace(/^scripts\//, '').replace(/\.js$/, '') + '.js';
                try {
                    n.script = fs.readFileSync(path.join(suiteDir, 'scripts', name), 'utf-8');
                } catch {
                    // missing or unreadable external script — leave inline content absent
                }
            }
        }

        if (n.type === 'block' && n.storage !== 'inline' && n.blockRef && suiteDir) {
            const ref = String(n.blockRef).replace(/\\/g, '/').replace(/^\.\//, '');
            const rel = ref.startsWith('blocks/')
                ? (ref.endsWith('.block.json') ? ref : `${ref}.block.json`)
                : `blocks/${ref.replace(/\.block\.json$/, '')}.block.json`;
            try {
                const data = JSON.parse(fs.readFileSync(path.join(suiteDir, rel), 'utf-8'));
                if (Array.isArray(data.nodes)) n.nodes = data.nodes;
            } catch {
                // missing or unreadable external block — keep metadata only
            }
        }

        for (const key of ['nodes', 'then', 'else', 'default']) {
            if (Array.isArray(n[key])) n[key] = walk(n[key]);
        }
        if (Array.isArray(n.elseif)) {
            n.elseif = n.elseif.map((branch: any) =>
                branch && Array.isArray(branch.nodes)
                    ? { ...branch, nodes: walk(branch.nodes) }
                    : branch
            );
        }
        if (Array.isArray(n.cases)) {
            n.cases = n.cases.map((c: any) =>
                c && Array.isArray(c.nodes) ? { ...c, nodes: walk(c.nodes) } : c
            );
        }
        return n;
    });

    return walk(nodes);
}

/**
 * Attach each request node's embedded suite copy (`request.json` + scripts) so
 * composite runs execute the suite's version instead of the live collection.
 *
 * The composite suite is temporary; `embeddedRequest` is a runtime-only field
 * and is never written back to `suite.json`.
 */
export function materializeEmbeddedRequests(nodes: any[], suiteDir: string | undefined): any[] {
    const walk = (list: any[]): any[] => (list || []).map(node => {
        if (!node || typeof node !== 'object') return node;
        const n: any = { ...node };

        if (n.type === 'request' && n.request?.slug) {
            const embedded = loadEmbeddedRequest(suiteDir, n.request.slug);
            if (embedded) {
                // Non-enumerable: the runner can read it, but webview messages
                // and `JSON.stringify` (e.g. accidental persistence) skip it.
                Object.defineProperty(n, 'embeddedRequest', {
                    value: embedded,
                    enumerable: false,
                    configurable: true,
                    writable: true,
                });
            }
        }

        for (const key of ['nodes', 'then', 'else', 'default']) {
            if (Array.isArray(n[key])) n[key] = walk(n[key]);
        }
        if (Array.isArray(n.elseif)) {
            n.elseif = n.elseif.map((branch: any) =>
                branch && Array.isArray(branch.nodes)
                    ? { ...branch, nodes: walk(branch.nodes) }
                    : branch
            );
        }
        if (Array.isArray(n.cases)) {
            n.cases = n.cases.map((c: any) =>
                c && Array.isArray(c.nodes) ? { ...c, nodes: walk(c.nodes) } : c
            );
        }
        return n;
    });

    return walk(nodes);
}
