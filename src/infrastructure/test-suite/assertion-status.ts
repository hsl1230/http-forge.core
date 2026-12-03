/**
 * Assertion status helpers.
 *
 * `status` is authoritative for new results. Legacy result files only have
 * `passed`/`skipped`, so fall back to those flags when status is absent.
 */

import type { AssertionStatus, TestAssertion } from '../../types/types';

type AssertionLike = Pick<TestAssertion, 'passed' | 'skipped' | 'status'>;

export function getAssertionStatus(assertion: AssertionLike): AssertionStatus {
    if (assertion.status) return assertion.status;
    if (assertion.skipped) return 'skipped';
    return assertion.passed ? 'passed' : 'failed';
}

export function isWarnedAssertion(assertion: AssertionLike): boolean {
    return getAssertionStatus(assertion) === 'warned';
}

/**
 * A request is warned when it passed but contains at least one warned
 * assertion. Failed requests are never classified as warned.
 */
export function isWarnedResult(result: {
    passed: boolean;
    warned?: boolean;
    assertions?: AssertionLike[];
}): boolean {
    if (!result.passed) return false;
    if (result.warned === true) return true;
    return (result.assertions ?? []).some(isWarnedAssertion);
}

/**
 * Compact result summaries use `p` for passed and `w`/`aw` for warned.
 */
export function isWarnedSummary(summary: {
    p?: boolean;
    w?: boolean;
    aw?: number;
}): boolean {
    return summary.w === true || (!!summary.p && (summary.aw ?? 0) > 0);
}
