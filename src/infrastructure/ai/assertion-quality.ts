/** E-05 assertion-quality rubric: warnings for weak, tautological or observed-behavior-only tests. */

export type AssertionQualitySeverity = 'ok' | 'warning' | 'error';

export interface AssertionQualityFinding {
  code: 'no_tests' | 'tautology' | 'status_only' | 'observed_error_status' | 'observed_behavior_only';
  severity: 'warning' | 'error' | 'info';
  message: string;
}

export interface AssertionQualityResult {
  severity: AssertionQualitySeverity;
  findings: AssertionQualityFinding[];
  matchesObservedBehavior: boolean;
  /** 0..100 heuristic; informational only, not a gate by default. */
  score: number;
}

const STATUS_ASSERTION = /(pm\.response\.to\.have\.status\s*\(\s*\d+\s*\)|pm\.response\.code\s*\)?\.to\.(?:eql|equal)\s*\(\s*\d+\s*\)|pm\.expect\s*\(\s*pm\.response\.code\s*\))/;
const TAUTOLOGY = /pm\.expect\s*\(\s*(?:true|1|'[^']*'|"[^"]*")\s*\)\.to\.(?:be\.true|(?:equal|eql)\s*\(\s*(?:true|1|'[^']*'|"[^"]*")\s*\))/i;
const MEANINGFUL_CONTENT = /(json|body|content-type|contentType|schema|assertions?\(|\.to\.have\.(?:jsonBody|property|keys)|pm\.expect\s*\(\s*(?!true\b|1\b))/i;

export function assessAssertionScript(script: string, options: { observedStatus?: number } = {}): AssertionQualityResult {
  const findings: AssertionQualityFinding[] = [];
  const trimmed = (script ?? '').trim();
  const testCount = (trimmed.match(/pm\.test\s*\(/g) ?? []).length;
  const statusOnly = STATUS_ASSERTION.test(trimmed) && !MEANINGFUL_CONTENT.test(trimmed.replace(/pm\.test\s*\([^)]*\)/g, ''));
  const tautological = TAUTOLOGY.test(trimmed);
  const assertsStatus = STATUS_ASSERTION.test(trimmed);
  const observedError = typeof options.observedStatus === 'number'
    && options.observedStatus >= 400
    && assertsStatus
    && trimmed.includes(String(options.observedStatus));

  if (testCount === 0) {
    findings.push({ code: 'no_tests', severity: 'error', message: 'Script contains no pm.test() assertions.' });
  }
  if (tautological) {
    findings.push({ code: 'tautology', severity: 'warning', message: 'Tautological assertion always passes and proves nothing about the API.' });
  }
  if (testCount > 0 && statusOnly) {
    findings.push({ code: 'status_only', severity: 'warning', message: 'Assertions check only the HTTP status; add content-type, shape, field or negative checks.' });
  }
  if (observedError) {
    findings.push({ code: 'observed_error_status', severity: 'warning', message: `Script accepts observed HTTP ${options.observedStatus}; confirm this is the intended contract and not masking a failed API call.` });
  }
  const matchesObservedBehavior = assertsStatus || MEANINGFUL_CONTENT.test(trimmed);
  if (matchesObservedBehavior && findings.length === 0 && testCount > 0) {
    findings.push({ code: 'observed_behavior_only', severity: 'info', message: 'Assertions reflect observed behaviour; verify they express the intended contract.' });
  }

  const hasError = findings.some((f) => f.severity === 'error');
  const hasWarning = findings.some((f) => f.severity === 'warning');
  const score = Math.max(0, 100 - findings.reduce((sum, f) => sum + (f.severity === 'error' ? 40 : f.severity === 'warning' ? 15 : 0), 0));
  return {
    severity: hasError ? 'error' : hasWarning ? 'warning' : 'ok',
    findings,
    matchesObservedBehavior,
    score,
  };
}

/** Convenience helper for proposal warnings: quality findings that need human review. */
export function assertionQualityWarnings(script: string, options: { observedStatus?: number } = {}): string[] {
  const result = assessAssertionScript(script, options);
  return result.findings
    .filter((finding) => finding.severity !== 'info')
    .map((finding) => `Assertion quality (${finding.code}): ${finding.message}`);
}
