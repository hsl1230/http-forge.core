/**
 * External suite references (`"type": "suite"` nodes).
 *
 * Implements docs/developer/hf-folder-hooks-spec.html §5: resolve a suite ref
 * relative to the suites root (directory format preferred, legacy flat format
 * supported), and validate a node graph before execution (missing refs,
 * hook targets, circular references).
 */

import * as fs from 'fs';
import * as path from 'path';
import { loadSuiteFromFile } from './hook-discovery';
import { migrateLegacyNodeScripts } from './legacy-node-scripts';
import { materializeExternalContent } from './external-content';

export interface ResolvedSuiteRef {
    /** Canonical ref relative to the suites root, without extension. */
    ref: string;
    /** Absolute path to the suite JSON file. */
    filePath: string;
    /** Directory that owns the suite (scripts/, blocks/ live here). */
    dir: string;
}

const HOOK_NAMES = new Set(['_setup', '_teardown']);

function toPosix(value: string): string {
    return value.split(path.sep).join('/');
}

function relativeTo(root: string, target: string): string {
    return toPosix(path.relative(root, target));
}

/**
 * Resolve a suite reference. `ref` is suites-root-relative without a file
 * extension; absolute paths are also accepted (planner-generated hook
 * wrappers use them).
 *
 * Resolution order for relative refs: `<ref>/suite.json` (directory format,
 * preferred) then `<ref>.suite.json` (legacy flat format).
 */
export function resolveSuiteRef(suitesDir: string, ref: string): ResolvedSuiteRef | undefined {
    if (!suitesDir) return undefined;
    const raw = String(ref ?? '').trim().replace(/\\/g, '/').replace(/^\.\//, '');
    if (!raw) return undefined;

    const root = path.resolve(suitesDir);

    if (path.isAbsolute(raw)) {
        const abs = path.resolve(raw);
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return undefined;
        const dir = path.dirname(abs);
        if (path.basename(abs) === 'suite.json') {
            return { ref: relativeTo(root, dir), filePath: abs, dir };
        }
        if (abs.endsWith('.suite.json')) {
            return {
                ref: relativeTo(root, abs).replace(/\.suite\.json$/, ''),
                filePath: abs,
                dir,
            };
        }
        return { ref: relativeTo(root, abs), filePath: abs, dir };
    }

    const id = raw
        .replace(/\/suite\.json$/, '')
        .replace(/\.suite\.json$/, '')
        .replace(/\/+$/, '');
    if (!id) return undefined;

    const dirCandidate = path.join(root, ...id.split('/'), 'suite.json');
    if (fs.existsSync(dirCandidate)) {
        return { ref: id, filePath: dirCandidate, dir: path.dirname(dirCandidate) };
    }

    const flatCandidate = `${path.join(root, ...id.split('/'))}.suite.json`;
    if (fs.existsSync(flatCandidate)) {
        return { ref: id, filePath: flatCandidate, dir: path.dirname(flatCandidate) };
    }

    return undefined;
}

/** True when a ref points at a reserved hook suite (`_setup`/`_teardown`). */
export function isHookSuiteRef(ref: string): boolean {
    const id = String(ref ?? '').trim().replace(/\\/g, '/').replace(/\.suite\.json$/, '').replace(/\/suite\.json$/, '');
    const last = id.split('/').filter(Boolean).pop() ?? '';
    return HOOK_NAMES.has(last);
}

/** Suites-root-relative ref for a stored suite (`<folderPath>/<id>`). */
export function suiteRefForSuite(suite: { id: string; folderPath?: string }): string {
    const folder = String(suite.folderPath ?? '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return folder ? `${folder}/${suite.id}` : suite.id;
}

/** Canonical suites-root-relative ref for an absolute hook suite path. */
export function suiteRefFromFilePath(suitesDir: string, filePath: string): string {
    const rel = relativeTo(path.resolve(suitesDir), path.resolve(filePath));
    return rel.replace(/\.suite\.json$/, '').replace(/\/suite\.json$/, '');
}

export interface SuiteReferencePreview {
    /** Canonical suites-root-relative ref. */
    ref: string;
    /** Referenced suite's display name. */
    name: string;
    /** Absolute path to the suite file. */
    filePath: string;
    /** Nodes ready for a read-only editor preview (external content resolved). */
    nodes: any[];
}

/**
 * Load a referenced suite for a read-only editor preview. Content is read
 * fresh from disk and external blocks/scripts are materialized; nothing is
 * cached or written back.
 */
export function loadSuiteReferencePreview(suitesDir: string, ref: string): SuiteReferencePreview | undefined {
    const resolved = resolveSuiteRef(suitesDir, ref);
    if (!resolved) return undefined;
    const data = loadSuiteFromFile(resolved.filePath);
    const nodes = materializeExternalContent(
        Array.isArray(data?.nodes) ? data.nodes : [],
        resolved.dir,
        data?.scripts
    );
    return {
        ref: resolved.ref,
        name: typeof data?.name === 'string' && data.name ? data.name : resolved.ref,
        filePath: resolved.filePath,
        nodes: migrateLegacyNodeScripts(nodes) as any[],
    };
}

/**
 * Validate every `"type": "suite"` node in a graph before execution.
 *
 * Fails fast (plan-build time) when a ref is missing, points at a hook suite
 * the author may not reference, or forms a cycle. Hook wrappers generated by
 * the composite planner (`node.hook === true`) are exempt from the hook-target
 * rule but still resolved.
 */
export function assertValidSuitePlan(nodes: any[], suitesDir: string): void {
    const visiting: string[] = [];
    const done = new Set<string>();
    const loaded = new Map<string, any>();

    const walk = (list: any[]): void => {
        for (const node of list ?? []) {
            if (!node || typeof node !== 'object') continue;

            if (String(node.type ?? '').toLowerCase() === 'suite') {
                const raw = String(node.suiteRef ?? '').trim();
                if (!raw) {
                    throw new Error('Suite node is missing "suiteRef"');
                }
                const resolved = resolveSuiteRef(suitesDir, raw);
                if (!resolved) {
                    throw new Error(`Suite reference not found: "${raw}"`);
                }
                if (node.hook !== true && isHookSuiteRef(resolved.ref)) {
                    throw new Error(
                        `Suite reference "${raw}" points at a hook suite; hook suites cannot be referenced by a suite node`
                    );
                }
                if (visiting.includes(resolved.ref)) {
                    const cycle = [...visiting, resolved.ref].join(' → ');
                    throw new Error(`Circular suite reference: ${cycle}`);
                }
                if (done.has(resolved.ref)) continue;

                let data = loaded.get(resolved.ref);
                if (data === undefined) {
                    data = loadSuiteFromFile(resolved.filePath);
                    loaded.set(resolved.ref, data);
                }
                visiting.push(resolved.ref);
                walk(Array.isArray(data?.nodes) ? data.nodes : []);
                visiting.pop();
                done.add(resolved.ref);
                continue;
            }

            for (const key of ['nodes', 'then', 'else', 'default']) {
                if (Array.isArray(node[key])) walk(node[key]);
            }
            if (Array.isArray(node.elseif)) {
                for (const branch of node.elseif) {
                    if (branch && Array.isArray(branch.nodes)) walk(branch.nodes);
                }
            }
            if (Array.isArray(node.cases)) {
                for (const entry of node.cases) {
                    if (entry && Array.isArray(entry.nodes)) walk(entry.nodes);
                }
            }
        }
    };

    walk(nodes);
}
