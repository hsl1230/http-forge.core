import { afterEach, describe, expect, it } from 'vitest';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  formatDeterministicEvaluationReport,
  runDeterministicEvaluation,
} from './deterministic-evaluation';

const originalReportPath = process.env.HTTP_FORGE_AI_EVAL_REPORT;

afterEach(() => {
  if (originalReportPath === undefined) delete process.env.HTTP_FORGE_AI_EVAL_REPORT;
  else process.env.HTTP_FORGE_AI_EVAL_REPORT = originalReportPath;
});

describe('deterministic AI evaluation', () => {
  it('passes every labeled failure/repair case and emits a report', async () => {
    const report = await runDeterministicEvaluation();
    // Visible in local runs and CI logs; also serves as the human-readable report.
    console.info(formatDeterministicEvaluationReport(report));

    expect(report.failures).toEqual([]);
    expect(report.summary).toMatchObject({
      passed: true,
      classificationAccuracy: 1,
      evidenceCompleteness: 1,
      evidenceSafety: 1,
      repairOutcomeAccuracy: 1,
      promptBoundaryCoverage: 1,
      cascadeAccuracy: 1,
    });
    expect(report.summary.failureCases).toBeGreaterThanOrEqual(10);
    expect(report.summary.repairCases).toBeGreaterThanOrEqual(5);
  });

  it('writes a machine-readable report when HTTP_FORGE_AI_EVAL_REPORT is set', async () => {
    const reportPath = join(tmpdir(), `http-forge-ai-eval-${process.pid}-${Date.now()}.json`);
    process.env.HTTP_FORGE_AI_EVAL_REPORT = reportPath;
    try {
      const report = await runDeterministicEvaluation();
      const written = JSON.parse(await readFile(reportPath, 'utf8')) as typeof report;
      expect(written.summary).toEqual(report.summary);
      expect(written.failures).toEqual([]);
    } finally {
      await rm(reportPath, { force: true });
    }
  });
});
