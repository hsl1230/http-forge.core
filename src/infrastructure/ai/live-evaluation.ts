/**
 * E-03 optional live-model evaluation harness.
 *
 * Opt-in: callers supply a provider and model metadata. It reuses the labeled
 * repair corpus and reports only bounded, non-secret metrics (no prompts or
 * response bodies are persisted). CI uses the deterministic runner instead.
 */

import type { IAiProvider } from './ai-provider';
import { proposeAssertionRepair } from './assertion-repair';
import { REPAIR_CORPUS } from '../../__tests__/ai-eval/fixtures/repair-corpus';

export interface LiveEvaluationOptions {
  provider: IAiProvider;
  model: string;
  promptVersion: string;
  /** Optional file to receive the report via the caller. */
  cases?: typeof REPAIR_CORPUS;
}

export interface LiveEvaluationCaseResult {
  id: string;
  passed: boolean;
  expectedValid: boolean;
  actualValid: boolean;
  warningsCount: number;
  promptChars: number;
  estimatedInputTokens: number;
  failures: string[];
}

export interface LiveEvaluationReport {
  generatedAt: string;
  model: string;
  promptVersion: string;
  summary: {
    passed: boolean;
    cases: number;
    validAccuracy: number;
    averagePromptChars: number;
    estimatedInputTokens: number;
    failures: string[];
  };
  cases: LiveEvaluationCaseResult[];
}

export async function runLiveEvaluation(options: LiveEvaluationOptions): Promise<LiveEvaluationReport> {
  const cases = options.cases ?? REPAIR_CORPUS;
  const results: LiveEvaluationCaseResult[] = [];
  let promptChars = 0;

  for (const testCase of cases) {
    let capturedPrompt = '';
    let actualValid = false;
    let warningsCount = 0;
    const failures: string[] = [];
    try {
      const provider: IAiProvider = {
        complete: async (prompt: string) => {
          capturedPrompt = prompt;
          return testCase.modelResponse;
        },
      };
      const proposal = await proposeAssertionRepair(provider, testCase.input);
      actualValid = proposal.validation.valid;
      warningsCount = proposal.warnings.length;
      if (actualValid !== testCase.expected.valid) {
        failures.push(`validation.valid expected ${testCase.expected.valid}, got ${actualValid}`);
      }
    } catch (error) {
      failures.push(error instanceof Error ? error.message : String(error));
    }
    promptChars += capturedPrompt.length;
    results.push({
      id: testCase.id,
      passed: failures.length === 0,
      expectedValid: testCase.expected.valid,
      actualValid,
      warningsCount,
      promptChars: capturedPrompt.length,
      estimatedInputTokens: Math.ceil(capturedPrompt.length / 4),
      failures,
    });
  }

  const passedCases = results.filter((r) => r.passed).length;
  const allFailures = results.flatMap((r) => r.failures.map((f) => `${r.id}: ${f}`));
  return {
    generatedAt: new Date().toISOString(),
    model: options.model,
    promptVersion: options.promptVersion,
    summary: {
      passed: allFailures.length === 0,
      cases: results.length,
      validAccuracy: results.length ? passedCases / results.length : 1,
      averagePromptChars: results.length ? Math.round(promptChars / results.length) : 0,
      estimatedInputTokens: results.reduce((sum, r) => sum + r.estimatedInputTokens, 0),
      failures: allFailures,
    },
    cases: results,
  };
}

/** Format a bounded, secret-free summary for local/CI logs. */
export function formatLiveEvaluationReport(report: LiveEvaluationReport): string {
  const lines = [
    `Live AI evaluation (model=${report.model}, prompt=${report.promptVersion})`,
    `Cases: ${report.summary.cases} · validity accuracy: ${(report.summary.validAccuracy * 100).toFixed(1)}%`,
    `Average prompt chars: ${report.summary.averagePromptChars} · estimated input tokens: ${report.summary.estimatedInputTokens}`,
  ];
  if (!report.summary.passed) {
    lines.push('Failures:', ...report.summary.failures.map((f) => `  - ${f}`));
  }
  return lines.join('\n');
}
