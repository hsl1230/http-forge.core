import { describe, expect, it } from 'vitest';
import { runLiveEvaluation } from '../infrastructure/ai/live-evaluation';

describe('E-03 opt-in live evaluation harness', () => {
  it('evaluates the corpus with an injected provider and reports model/prompt metadata without secrets', async () => {
    const report = await runLiveEvaluation({
      provider: { complete: async () => '[]' },
      model: 'test-model',
      promptVersion: 'v1',
    });
    expect(report.model).toBe('test-model');
    expect(report.promptVersion).toBe('v1');
    expect(report.summary.cases).toBeGreaterThanOrEqual(5);
    expect(report.summary.estimatedInputTokens).toBeGreaterThan(0);
    expect(report.cases.every((c) => typeof c.passed === 'boolean')).toBe(true);
    const serialized = JSON.stringify(report);
    expect(serialized).not.toContain('never-send');
    expect(serialized).not.toContain('password');
  });
});
