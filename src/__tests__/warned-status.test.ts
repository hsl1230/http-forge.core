/**
 * Warned run status persistence/reporting.
 *
 * A warned request passes but is counted separately so pass rate is
 * (passed + warned) / totalRequests and reports render amber warnings.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigService } from '../infrastructure/config/config-service';
import { ResultStorageService } from '../infrastructure/test-suite/result-storage-service';
import { StatisticsService } from '../infrastructure/test-suite/statistics-service';
import type { ExecutionResult, TestAssertion } from '../types/types';

const tempDirs: string[] = [];

afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

function makeResult(
    name: string,
    assertions: TestAssertion[],
    warned: boolean
): ExecutionResult {
    return {
        requestId: name.toLowerCase().replace(/\s+/g, '-'),
        name,
        executedRequest: {
            url: `https://api.example.test/${name}`,
            method: 'GET',
            headers: {},
            body: { type: 'none', content: null },
            params: {},
            query: {},
        },
        response: {
            status: 200,
            statusText: 'OK',
            headers: { 'content-type': 'application/json' },
            cookies: [],
            body: { ok: true },
            time: 12,
            size: 11,
        },
        duration: 12,
        timestamp: Date.now(),
        passed: true,
        warned,
        assertions,
    };
}

describe('warned statistics', () => {
    it('counts warned separately and includes it in pass rate', () => {
        const stats = new StatisticsService();
        stats.start();
        stats.addResult('plain', 'Plain', 10, true, false);
        stats.addResult('warn', 'Warn', 12, true, false, undefined, true);
        stats.addResult('fail', 'Fail', 14, false, false);

        const summary = stats.getStatistics().summary;
        expect(summary).toMatchObject({
            totalRequests: 3,
            passed: 1,
            warned: 1,
            failed: 1,
            passRate: 66.7,
        });
        expect(stats.getStatistics().byRequest.get('warn')).toMatchObject({
            passed: 0,
            warned: 1,
            failed: 0,
        });
    });
});

describe('warned run status', () => {
    it('persists warned request/assertion stats and renders reports', async () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'http-forge-warned-'));
        tempDirs.push(workspace);
        const config = new ConfigService(workspace);
        const storage = new ResultStorageService(config);
        const runId = await storage.initializeRun(
            'warning-suite',
            'Warning Suite',
            'test',
            { iterations: 1, delayBetweenRequests: 0, stopOnError: false }
        );

        await storage.saveResult(1, makeResult('plain pass', [
            { name: 'status is 200', passed: true, status: 'passed' },
        ], false));
        await storage.saveResult(1, makeResult('soft warning', [
            { name: 'status is 200', passed: true, status: 'passed' },
            { name: 'deprecated header', passed: true, status: 'warned', message: 'X-Legacy is deprecated' },
        ], true));

        const runDir = path.join(storage.getBasePath(), 'warning-suite', runId);
        const reportPath = await storage.finalizeRun('completed', true);
        expect(reportPath).toBeTruthy();
        expect(fs.existsSync(reportPath!)).toBe(true);

        const manifest = JSON.parse(fs.readFileSync(path.join(runDir, 'manifest.json'), 'utf-8'));
        expect(manifest.stats).toMatchObject({
            totalRequests: 2,
            passed: 1,
            warned: 1,
            failed: 0,
        });
        expect(manifest.requestStats['soft-warning'].warned).toBe(1);

        const page = JSON.parse(fs.readFileSync(path.join(runDir, 'index', 'page-0001.json'), 'utf-8'));
        const warnedSummary = page.summaries.find((s: any) => s.n === 'soft warning');
        expect(warnedSummary).toMatchObject({ p: true, w: true, ap: 1, aw: 1 });

        expect(manifest.totalIndexPages).toBe(1);

        const resultFile = fs.readdirSync(path.join(runDir, 'results'))
            .find(name => name.includes('soft-warning'));
        expect(resultFile).toBeTruthy();
        const details = JSON.parse(fs.readFileSync(path.join(runDir, 'results', resultFile!), 'utf-8'));
        expect(details.warned).toBe(true);
        expect(details.assertions.find((a: any) => a.name === 'deprecated header').status).toBe('warned');

        const html = fs.readFileSync(reportPath!, 'utf-8');
        expect(html).toContain('Warned');
        expect(html).toContain('⚠');
        expect(html).toContain('100%');

        const markdown = fs.readFileSync(path.join(runDir, 'run-summary.md'), 'utf-8');
        expect(markdown).toContain('| ⚠️ Warned | 1 |');
        expect(markdown).toContain('## ⚠️ Warned Requests');
        expect(markdown).toContain('deprecated header');
        expect(markdown).toContain('X-Legacy is deprecated');
    });
});
