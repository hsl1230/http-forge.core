/**
 * Assembles the public result object for a suite/collection run.
 * Pure formatting — no execution state.
 */
export interface SuiteRunOutputInput {
  suiteName: string;
  summaryKey: 'suite' | 'collection';
  environment: string;
  passed: number;
  failed: number;
  warned: number;
  iterations: number;
  concurrency: number;
  include: string[];
  failedResults: object[];
  perRequestResults: object[];
  reportPath: string | null;
  junitPath: string | null;
  durationMs: unknown;
  eligibleRequestCount: number;
  noAssertionNames: Set<string>;
  /** Composite runs: per-suite failures isolated by the flow runner. */
  suiteErrors?: Array<{ suite: string; error: string }>;
}

export function buildSuiteRunOutput(input: SuiteRunOutputInput): Record<string, unknown> {
  const total = input.passed + input.warned + input.failed;
  const out: Record<string, unknown> = {
    [input.summaryKey]: input.suiteName,
    environment: input.environment,
    summary: {
      total,
      passed: input.passed,
      failed: input.failed,
      warned: input.warned,
      ...(input.iterations > 1 ? { iterations: input.iterations } : {}),
      ...(input.concurrency > 1 ? { concurrency: input.concurrency } : {}),
      allPassed: input.failed === 0,
      ...(input.suiteErrors?.length ? { suiteErrors: input.suiteErrors.length } : {}),
      ...(input.durationMs ? { durationMs: input.durationMs } : {}),
    },
  };

  if (input.suiteErrors?.length) {
    out.suiteErrors = input.suiteErrors;
  }
  if (input.failed > 0 || input.include.includes('failedOnly')) {
    out.failedRequests = input.failedResults;
  }
  if (input.include.includes('perRequest')) {
    out.results = input.perRequestResults;
  }
  if (input.reportPath !== null) {
    out.report = {
      uri: `file://${input.reportPath}`,
      hint: 'Click the URI to open the HTML report in your browser',
    };
  }
  if (input.junitPath !== null) {
    out.junitReport = { path: input.junitPath };
  }

  if (input.noAssertionNames.size > 0) {
    const uniqueTotal = Math.max(input.eligibleRequestCount, 1);
    const noAssertCount = input.noAssertionNames.size;
    const examples = Array.from(input.noAssertionNames).slice(0, 5);
    out.noAssertionExamples = examples;
    const suiteName = input.suiteName;
    if (noAssertCount / uniqueTotal > 0.5) {
      out._suggestions = [
        `${noAssertCount}/${uniqueTotal} requests have no pm.test() assertions. ` +
        `Invoke the "review-collection" prompt (collection="${suiteName}") ` +
        `for a full coverage analysis and to identify assertion gaps.`,
      ];
    } else {
      const exampleList = examples.map((n) => `"${n}"`).join(', ');
      out._suggestions = [
        `${noAssertCount} request(s) have no pm.test() assertions: ${exampleList}. ` +
        `Invoke the "suggest-assertions" prompt (collection="${suiteName}") ` +
        `to generate test coverage for them.`,
      ];
    }
  }

  return out;
}
