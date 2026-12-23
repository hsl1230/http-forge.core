import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  aiLoopMetricsEnabled,
  formatAiLoopMetrics,
  readAiLoopMetrics,
  recordAiLoopMetric,
} from '../infrastructure/metrics/ai-loop-metrics';

let workspace: string | undefined;
afterEach(async () => {
  if (workspace) await fs.rm(workspace, { recursive: true, force: true });
  workspace = undefined;
});

describe('E-04 opt-in AI loop product metrics', () => {
  it('records only counts locally when enabled and does nothing when disabled', async () => {
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'http-forge-metrics-'));
    await recordAiLoopMetric(workspace, 'proposal_generated', { enabled: false });
    expect(await readAiLoopMetrics(workspace)).toMatchObject({ events: {} });

    await recordAiLoopMetric(workspace, 'proposal_generated', { enabled: true });
    await recordAiLoopMetric(workspace, 'proposal_applied', { enabled: true });
    const metrics = await readAiLoopMetrics(workspace);
    expect(metrics.events).toEqual({ proposal_generated: 1, proposal_applied: 1 });
    expect(formatAiLoopMetrics(metrics)).toContain('proposal_applied: 1');
    const raw = await fs.readFile(path.join(workspace, '.http-forge', 'metrics', 'ai-loop.json'), 'utf8');
    expect(raw).not.toContain('password');
    expect(raw).not.toContain('http');
    expect(aiLoopMetricsEnabled()).toBe(process.env.HTTP_FORGE_AI_METRICS === '1');
  });
});

describe('E-04 artifact retention outcomes', () => {
  it('distinguishes retained, edited and rejected/removed outcomes', async () => {
    const { recordArtifactRetention } = await import('../infrastructure/metrics/ai-loop-metrics');
    workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'http-forge-metrics-'));
    await recordArtifactRetention(workspace, 'retained', { enabled: true });
    await recordArtifactRetention(workspace, 'edited', { enabled: true });
    await recordArtifactRetention(workspace, 'rejected_removed', { enabled: true });
    const metrics = await readAiLoopMetrics(workspace);
    expect(metrics.events).toMatchObject({
      artifact_retained: 1,
      artifact_edited: 1,
      artifact_rejected_removed: 1,
    });
  });
});
