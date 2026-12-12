/**
 * Legacy suite node script migration.
 *
 * Early suite JSON allowed request nodes to carry `preRequestScript` /
 * `postResponseScript` arrays. The suite model now has a single per-request
 * script location (the request's own `scripts/`) plus explicit `script` nodes.
 * This helper converts legacy request-node scripts into adjacent `script` nodes
 * so loading and re-saving a suite removes the old fields without dropping the
 * script text.
 */

import type { SuiteFlowNode } from './interfaces';

function scriptText(value: unknown): string | undefined {
    if (typeof value === 'string') {
        return value;
    }
    if (Array.isArray(value)) {
        const lines = value.filter((line): line is string => typeof line === 'string');
        return lines.length > 0 ? lines.join('\n') : undefined;
    }
    return undefined;
}

function migrateNodeArray(nodes: unknown): SuiteFlowNode[] {
    if (!Array.isArray(nodes)) {
        return [];
    }

    const out: SuiteFlowNode[] = [];
    for (const raw of nodes) {
        if (!raw || typeof raw !== 'object') {
            continue;
        }

        const node = raw as Record<string, any>;
        const pre = scriptText(node.preRequestScript);
        const post = scriptText(node.postResponseScript);
        const enabled = node.enabled !== false;
        delete node.preRequestScript;
        delete node.postResponseScript;

        // External suite nodes used `suitePath` before the folder-hooks spec
        // settled on `suiteRef`. Migrate on load so only one field exists.
        if (String(node.type).toLowerCase() === 'suite') {
            if (!node.suiteRef && typeof node.suitePath === 'string' && node.suitePath.trim()) {
                node.suiteRef = node.suitePath;
            }
            delete node.suitePath;
        }

        for (const key of ['then', 'nodes', 'body', 'else', 'elseNodes', 'default', 'defaultNodes']) {
            if (Array.isArray(node[key])) {
                node[key] = migrateNodeArray(node[key]);
            }
        }
        if (Array.isArray(node.elseif)) {
            for (const branch of node.elseif) {
                if (!branch || typeof branch !== 'object') continue;
                for (const key of ['then', 'nodes', 'body']) {
                    if (Array.isArray(branch[key])) {
                        branch[key] = migrateNodeArray(branch[key]);
                    }
                }
            }
        }
        if (Array.isArray(node.cases)) {
            for (const branch of node.cases) {
                if (!branch || typeof branch !== 'object') continue;
                for (const key of ['then', 'nodes', 'body']) {
                    if (Array.isArray(branch[key])) {
                        branch[key] = migrateNodeArray(branch[key]);
                    }
                }
            }
        }

        const preNode = pre
            ? {
                type: 'script' as const,
                name: `${node.name || 'request'} pre`,
                phase: 'pre' as const,
                enabled,
                script: pre,
            }
            : undefined;
        const postNode = post
            ? {
                type: 'script' as const,
                name: `${node.name || 'request'} post`,
                phase: 'post' as const,
                enabled,
                script: post,
            }
            : undefined;

        // A request condition guards the request node. Wrapping the request and
        // its migrated scripts in a block preserves the "evaluate once" guard:
        // the scripts still run only when the request runs, and a post script
        // cannot be skipped by variables the request itself changed.
        const condition = typeof node.condition === 'string' && node.condition.trim()
            ? node.condition
            : undefined;
        if (condition && (preNode || postNode)) {
            delete node.condition;
            const inner: SuiteFlowNode[] = [];
            if (preNode) inner.push(preNode);
            inner.push(node as SuiteFlowNode);
            if (postNode) inner.push(postNode);
            out.push({
                type: 'block',
                name: node.name || 'request',
                condition,
                enabled,
                nodes: inner,
            });
            continue;
        }

        if (preNode) {
            out.push(preNode);
        }
        out.push(node as SuiteFlowNode);
        if (postNode) {
            out.push(postNode);
        }
    }

    return out;
}

/** Convert legacy request-node script fields into adjacent `script` nodes. */
export function migrateLegacyNodeScripts(nodes: unknown): SuiteFlowNode[] {
    return migrateNodeArray(nodes);
}
