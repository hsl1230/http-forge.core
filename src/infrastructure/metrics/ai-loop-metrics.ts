/**
 * E-04 opt-in, local-first AI-loop product metrics.
 *
 * Only counts are stored; request/response bodies, headers, URLs and secrets
 * are never collected. Recording is disabled unless HTTP_FORGE_AI_METRICS=1.
 * There is no upload path in this module.
 */

import * as fs from 'fs/promises';
import * as path from 'path';

export const AI_LOOP_METRIC_EVENTS = [
  'eligible_case', 'proposal_generated', 'proposal_previewed',
  'proposal_applied', 'proposal_rejected', 'verification_verified',
  'verification_failed', 'verification_inconclusive', 'task_completed',
  'artifact_retained', 'artifact_edited', 'artifact_rejected_removed',
] as const;

export type AiLoopMetricEvent = typeof AI_LOOP_METRIC_EVENTS[number];

export interface AiLoopMetrics {
  version: 1;
  events: Partial<Record<AiLoopMetricEvent, number>>;
  updatedAt: string;
}

export function aiLoopMetricsEnabled(): boolean {
  return process.env.HTTP_FORGE_AI_METRICS === '1';
}

function metricsPath(workspaceFolder: string): string {
  return path.join(workspaceFolder, '.http-forge', 'metrics', 'ai-loop.json');
}

export async function readAiLoopMetrics(workspaceFolder: string): Promise<AiLoopMetrics> {
  try {
    const raw = JSON.parse(await fs.readFile(metricsPath(workspaceFolder), 'utf8')) as AiLoopMetrics;
    return { version: 1, events: raw.events ?? {}, updatedAt: raw.updatedAt ?? new Date(0).toISOString() };
  } catch {
    return { version: 1, events: {}, updatedAt: new Date(0).toISOString() };
  }
}

export async function recordAiLoopMetric(
  workspaceFolder: string | undefined,
  event: AiLoopMetricEvent,
  options: { enabled?: boolean; amount?: number } = {},
): Promise<void> {
  if (!workspaceFolder) return;
  const enabled = options.enabled ?? aiLoopMetricsEnabled();
  if (!enabled) return;
  const file = metricsPath(workspaceFolder);
  const current = await readAiLoopMetrics(workspaceFolder);
  current.events[event] = (current.events[event] ?? 0) + (options.amount ?? 1);
  current.updatedAt = new Date().toISOString();
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(current, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
}

/** Record an artifact-retention outcome separately from rejection/removal. */
export async function recordArtifactRetention(
  workspaceFolder: string | undefined,
  outcome: 'retained' | 'edited' | 'rejected_removed',
  options: { enabled?: boolean } = {},
): Promise<void> {
  const event: AiLoopMetricEvent = outcome === 'retained' ? 'artifact_retained'
    : outcome === 'edited' ? 'artifact_edited' : 'artifact_rejected_removed';
  await recordAiLoopMetric(workspaceFolder, event, options);
}

export function formatAiLoopMetrics(metrics: AiLoopMetrics): string {
  const lines = [`AI loop metrics (local only, updated ${metrics.updatedAt})`];
  for (const event of AI_LOOP_METRIC_EVENTS) {
    if (metrics.events[event] !== undefined) lines.push(`  ${event}: ${metrics.events[event]}`);
  }
  return lines.join('\n');
}
