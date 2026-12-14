/**
 * Coverage Report Tests
 *
 * Verifies endpoint coverage derivation from collections + suites, the trend
 * series from stored run manifests, and the self-contained HTML export.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  buildCoverageTrend,
  computeCoverage,
  renderCoverageReportHtml,
} from '../infrastructure/analysis/coverage-report';
import type { Collection } from '../types/collection';
import type { TestSuite } from '../infrastructure/test-suite/interfaces';

function makeCollection(): Collection {
  return {
    id: 'c1',
    name: 'Users',
    items: [
      {
        type: 'request',
        id: 'r1',
        name: 'List users',
        method: 'GET',
        url: 'https://api.example.com/users',
      },
      {
        type: 'folder',
        id: 'f1',
        name: 'Admin',
        items: [
          {
            type: 'request',
            id: 'r2',
            name: 'Delete user',
            method: 'DELETE',
            url: 'https://api.example.com/users/1',
          },
        ],
      },
    ],
  };
}

function makeSuite(): TestSuite {
  return {
    id: 's1',
    name: 'Users suite',
    nodes: [
      {
        type: 'request',
        request: {
          collectionId: 'c1',
          collectionName: 'Users',
          requestId: 'r1',
          name: 'List users',
          method: 'GET',
          folderPath: '',
        },
      },
      { type: 'block', name: 'nested', nodes: [] },
    ],
    config: { iterations: 1, delayBetweenRequests: 0, stopOnError: false },
    createdAt: 0,
    updatedAt: 0,
  };
}

describe('computeCoverage', () => {
  it('marks requests referenced by suite nodes as tested', () => {
    const report = computeCoverage([makeCollection()], [makeSuite()]);

    expect(report.total).toBe(2);
    expect(report.tested).toBe(1);
    expect(report.percent).toBe(50);
    const byId = Object.fromEntries(
      report.endpoints.map((endpoint) => [endpoint.requestId, endpoint])
    );
    expect(byId.r1.tested).toBe(true);
    expect(byId.r2).toMatchObject({ tested: false, folderPath: 'Admin' });
  });

  it('matches by method+name for hand-written suites without ids', () => {
    const suite: TestSuite = {
      ...makeSuite(),
      nodes: [
        {
          type: 'request',
          request: {
            collectionId: '',
            collectionName: '',
            requestId: '',
            name: 'Delete user',
            method: 'DELETE',
            folderPath: '',
          },
        },
      ],
    };
    const report = computeCoverage([makeCollection()], [suite]);
    expect(report.endpoints.find((e) => e.requestId === 'r2')?.tested).toBe(true);
  });

  it('reports 0% for an empty collection', () => {
    const report = computeCoverage([{ id: 'c', name: 'Empty', items: [] }], []);
    expect(report).toMatchObject({ total: 0, tested: 0, percent: 0 });
  });
});

describe('buildCoverageTrend', () => {
  const root = '/tmp/opencode/coverage-trend-test';

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('returns oldest→newest completed runs with covered counts', () => {
    const runDir = path.join(root, 's1', 'run1');
    fs.mkdirSync(runDir, { recursive: true });
    fs.writeFileSync(
      path.join(runDir, 'manifest.json'),
      JSON.stringify({
        runId: 'run1',
        suiteId: 's1',
        suiteName: 'Users suite',
        startTime: '2026-01-01T00:00:00.000Z',
        status: 'completed',
        requestStats: { r1: {} },
      })
    );

    const trend = buildCoverageTrend(root, [makeCollection()]);
    expect(trend).toHaveLength(1);
    expect(trend[0]).toMatchObject({
      runId: 'run1',
      covered: 1,
      total: 2,
      percent: 50,
    });
  });

  it('skips in-progress and unreadable manifests', () => {
    const runningDir = path.join(root, 's1', 'running');
    fs.mkdirSync(runningDir, { recursive: true });
    fs.writeFileSync(
      path.join(runningDir, 'manifest.json'),
      JSON.stringify({ status: 'running', startTime: '2026-01-01T00:00:00Z' })
    );
    const brokenDir = path.join(root, 's1', 'broken');
    fs.mkdirSync(brokenDir, { recursive: true });
    fs.writeFileSync(path.join(brokenDir, 'manifest.json'), '{not json');

    expect(buildCoverageTrend(root, [makeCollection()])).toEqual([]);
  });
});

describe('renderCoverageReportHtml', () => {
  it('renders summary, heatmap, trend, and an export button', () => {
    const report = computeCoverage([makeCollection()], [makeSuite()]);
    const trend = [
      {
        runId: 'run1',
        suiteId: 's1',
        suiteName: 'Users suite',
        startTime: '2026-01-01T00:00:00.000Z',
        covered: 1,
        total: 2,
        percent: 50,
      },
    ];
    const html = renderCoverageReportHtml(report, trend, { nonce: 'abc123' });

    expect(html).toContain('Test Coverage Report');
    expect(html).toContain('export-coverage');
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).toContain('50%');
    expect(html).toContain('List users');
    expect(html).toContain('trend-fill');
  });
});
