/**
 * Coverage Report
 *
 * Computes endpoint coverage from collections + test suites and derives a
 * trend series from the stored run manifests. The same report powers the VS
 * Code coverage panel and its HTML export, so the calculation lives in core.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { Collection, CollectionItem, CollectionRequestItem } from '../../types/collection';
import type { SuiteFlowNode, TestSuite } from '../test-suite/interfaces';

export interface CoverageEndpoint {
    collectionId: string;
    collectionName: string;
    folderPath: string;
    requestId: string;
    name: string;
    method: string;
    tested: boolean;
}

export interface CoverageReport {
    endpoints: CoverageEndpoint[];
    total: number;
    tested: number;
    percent: number;
    collections: string[];
}

export interface CoverageTrendPoint {
    runId: string;
    suiteId: string;
    suiteName: string;
    startTime: string;
    covered: number;
    total: number;
    percent: number;
}

export interface CoverageRenderOptions {
    /** CSP nonce for the inline script that wires the Export button. */
    nonce?: string;
}

/**
 * Compute per-request coverage. A request counts as tested when a suite node
 * references the same collection + request id (with a method/name fallback for
 * hand-written suites that predate the id fields).
 */
export function computeCoverage(
    collections: Collection[],
    suites: TestSuite[]
): CoverageReport {
    const refs = collectSuiteRequestRefs(suites);
    const endpoints: CoverageEndpoint[] = [];
    const collectionNames: string[] = [];

    for (const collection of collections) {
        collectionNames.push(collection.name);
        walkRequests(collection.items ?? [], '', (request, folderPath) => {
            const byId = refs.ids.has(`${collection.id}:${request.id}`);
            const byName = refs.names.has(
                `${(request.method ?? 'GET').toUpperCase()}:${request.name}`
            );
            endpoints.push({
                collectionId: collection.id,
                collectionName: collection.name,
                folderPath,
                requestId: request.id,
                name: request.name,
                method: (request.method ?? 'GET').toUpperCase(),
                tested: byId || byName,
            });
        });
    }

    const tested = endpoints.filter((endpoint) => endpoint.tested).length;
    return {
        endpoints,
        total: endpoints.length,
        tested,
        percent: endpoints.length > 0 ? Math.round((tested / endpoints.length) * 100) : 0,
        collections: collectionNames,
    };
}

/**
 * Read stored run manifests and return coverage percentages over time.
 * Returns up to `limit` most recent completed runs, oldest → newest.
 */
export function buildCoverageTrend(
    resultsPath: string,
    collections: Collection[],
    limit = 10
): CoverageTrendPoint[] {
    const allIds = new Set<string>();
    for (const collection of collections) {
        walkRequests(collection.items ?? [], '', (request) => {
            allIds.add(request.id);
        });
    }
    const total = allIds.size;

    const manifests: Array<{
        runId: string;
        suiteId: string;
        suiteName: string;
        startTime: string;
        requestIds: string[];
    }> = [];

    if (fs.existsSync(resultsPath) && fs.statSync(resultsPath).isDirectory()) {
        for (const suiteId of readDirNames(resultsPath)) {
            const suitePath = path.join(resultsPath, suiteId);
            for (const runId of readDirNames(suitePath)) {
                const manifestPath = path.join(suitePath, runId, 'manifest.json');
                try {
                    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
                    if (!manifest || manifest.status === 'running') continue;
                    if (!manifest.startTime) continue;
                    manifests.push({
                        runId: String(manifest.runId ?? runId),
                        suiteId: String(manifest.suiteId ?? suiteId),
                        suiteName: String(manifest.suiteName ?? suiteId),
                        startTime: String(manifest.startTime),
                        requestIds: Object.keys(manifest.requestStats ?? {}),
                    });
                } catch {
                    // Skip unreadable/partial manifests.
                }
            }
        }
    }

    manifests.sort((a, b) => a.startTime.localeCompare(b.startTime));
    return manifests.slice(-Math.max(1, limit)).map((manifest) => {
        const covered = manifest.requestIds.filter((id) => allIds.has(id)).length;
        return {
            runId: manifest.runId,
            suiteId: manifest.suiteId,
            suiteName: manifest.suiteName,
            startTime: manifest.startTime,
            covered,
            total,
            percent: total > 0 ? Math.round((covered / total) * 100) : 0,
        };
    });
}

/** Render the coverage dashboard as a self-contained HTML document. */
export function renderCoverageReportHtml(
    report: CoverageReport,
    trends: CoverageTrendPoint[] = [],
    options: CoverageRenderOptions = {}
): string {
    const rows = report.endpoints
        .map(
            (endpoint) => `
            <tr class="${endpoint.tested ? 'tested' : 'untested'}">
                <td>${escapeHtml(endpoint.method)}</td>
                <td>${escapeHtml(endpoint.collectionName)}</td>
                <td>${escapeHtml(
                    endpoint.folderPath
                        ? `${endpoint.folderPath}/${endpoint.name}`
                        : endpoint.name
                )}</td>
                <td>${endpoint.tested ? '✅ Tested' : '❌ Untested'}</td>
            </tr>`
        )
        .join('');

    const heatmap = report.endpoints
        .map(
            (endpoint) =>
                `<div class="heatmap-cell ${endpoint.tested ? 'tested' : 'untested'}" title="${escapeHtml(
                    `${endpoint.method} ${endpoint.folderPath ? `${endpoint.folderPath}/` : ''}${endpoint.name}`
                )}">${escapeHtml(endpoint.method.charAt(0))}</div>`
        )
        .join('');

    const trendRows = trends
        .map(
            (point) => `
            <div class="trend-row">
                <span class="trend-label" title="${escapeHtml(point.suiteName)}">
                    ${escapeHtml(formatTimestamp(point.startTime))}
                </span>
                <div class="trend-bar"><div class="trend-fill" style="width: ${point.percent}%"></div></div>
                <span class="trend-value">${point.percent}% (${point.covered}/${point.total})</span>
            </div>`
        )
        .join('');

    const nonceAttribute = options.nonce ? ` nonce="${escapeHtml(options.nonce)}"` : '';
    const scriptPolicy = options.nonce
        ? `script-src 'nonce-${escapeHtml(options.nonce)}'`
        : `script-src 'unsafe-inline'`;

    return `<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; ${scriptPolicy};">
    <title>Test Coverage Report</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; padding: 20px; background: #1e1e1e; color: #d4d4d4; }
        h1 { color: #569cd6; }
        .toolbar { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
        button { background: #0e639c; color: #fff; border: 0; border-radius: 4px; padding: 8px 14px; cursor: pointer; font-size: 13px; }
        button:hover { background: #1177bb; }
        .summary { display: flex; gap: 20px; margin: 20px 0; flex-wrap: wrap; }
        .card { background: #2d2d2d; padding: 15px; border-radius: 8px; min-width: 120px; text-align: center; }
        .card h2 { margin: 0; font-size: 2em; }
        .card p { margin: 5px 0 0; color: #888; }
        table { width: 100%; border-collapse: collapse; margin-top: 20px; }
        th, td { padding: 8px 12px; text-align: left; border-bottom: 1px solid #333; }
        th { background: #2d2d2d; color: #569cd6; }
        tr.tested { background: rgba(40, 167, 69, 0.1); }
        tr.untested { background: rgba(220, 53, 69, 0.1); }
        .progress { width: 100%; height: 20px; background: #333; border-radius: 10px; overflow: hidden; margin: 10px 0; }
        .progress-bar { height: 100%; background: linear-gradient(90deg, #5cb85c, #28a745); transition: width 0.3s; }
        .heatmap { display: grid; grid-template-columns: repeat(auto-fill, minmax(24px, 1fr)); gap: 2px; margin: 10px 0; max-width: 600px; }
        .heatmap-cell { width: 24px; height: 24px; border-radius: 3px; display: flex; align-items: center; justify-content: center; font-size: 10px; font-weight: bold; color: #fff; }
        .heatmap-cell.tested { background: #28a745; }
        .heatmap-cell.untested { background: #dc3545; }
        .trend-row { display: flex; align-items: center; gap: 10px; margin: 6px 0; }
        .trend-label { width: 150px; color: #888; font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .trend-bar { flex: 1; max-width: 360px; height: 12px; background: #333; border-radius: 6px; overflow: hidden; }
        .trend-fill { height: 100%; background: #3794ff; }
        .trend-value { font-size: 12px; color: #aaa; }
        .empty { color: #888; font-style: italic; }
    </style>
</head>
<body>
    <div class="toolbar">
        <h1>Test Coverage Report</h1>
        <button id="export-coverage">Export HTML</button>
    </div>
    <div class="summary">
        <div class="card"><h2>${report.total}</h2><p>Total Endpoints</p></div>
        <div class="card"><h2>${report.tested}</h2><p>Tested</p></div>
        <div class="card"><h2>${report.total - report.tested}</h2><p>Untested</p></div>
        <div class="card"><h2>${report.percent}%</h2><p>Coverage</p></div>
    </div>
    <div class="progress"><div class="progress-bar" style="width: ${report.percent}%"></div></div>
    <h2>Coverage Trend</h2>
    ${trendRows || '<p class="empty">No completed runs recorded yet.</p>'}
    <h2>Coverage Heatmap</h2>
    <div class="heatmap">${heatmap || '<p class="empty">No endpoints found.</p>'}</div>
    <h2>Endpoint Details</h2>
    <table>
        <thead><tr><th>Method</th><th>Collection</th><th>Endpoint</th><th>Status</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="4" class="empty">No endpoints found.</td></tr>'}</tbody>
    </table>
    <script${nonceAttribute}>
        (function () {
            const button = document.getElementById('export-coverage');
            if (!button) return;
            button.addEventListener('click', function () {
                const api = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;
                if (api) api.postMessage({ command: 'exportCoverage' });
            });
        })();
    </script>
</body>
</html>`;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function walkRequests(
    items: CollectionItem[],
    folderPath: string,
    visit: (request: CollectionRequestItem, folderPath: string) => void
): void {
    for (const item of items) {
        if (item.type === 'request') {
            visit(item, folderPath);
        } else if (item.type === 'folder') {
            walkRequests(
                item.items ?? [],
                folderPath ? `${folderPath}/${item.name}` : item.name,
                visit
            );
        }
    }
}

function collectSuiteRequestRefs(suites: TestSuite[]): {
    ids: Set<string>;
    names: Set<string>;
} {
    const ids = new Set<string>();
    const names = new Set<string>();

    const visit = (nodes: SuiteFlowNode[] | undefined): void => {
        for (const node of nodes ?? []) {
            switch (node.type) {
                case 'request': {
                    const request = node.request;
                    if (request?.collectionId && request.requestId) {
                        ids.add(`${request.collectionId}:${request.requestId}`);
                    }
                    if (request?.name) {
                        names.add(`${(request.method ?? 'GET').toUpperCase()}:${request.name}`);
                    }
                    break;
                }
                case 'block':
                    visit(node.nodes);
                    break;
                case 'if':
                    visit(node.then);
                    for (const branch of node.elseif ?? []) visit(branch.nodes);
                    visit(node.else);
                    break;
                case 'switch':
                    for (const item of node.cases ?? []) visit(item.nodes);
                    visit(node.default);
                    break;
                case 'for':
                case 'while':
                    visit(node.nodes);
                    break;
                default:
                    break;
            }
        }
    };

    for (const suite of suites) visit(suite.nodes);
    return { ids, names };
}

function readDirNames(dir: string): string[] {
    try {
        return fs
            .readdirSync(dir, { withFileTypes: true })
            .filter((entry) => entry.isDirectory())
            .map((entry) => entry.name)
            .sort();
    } catch {
        return [];
    }
}

function formatTimestamp(value: string): string {
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? value
        : date.toLocaleString(undefined, {
              month: 'short',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
          });
}

function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
