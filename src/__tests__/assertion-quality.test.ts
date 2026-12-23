import { describe, expect, it } from 'vitest';
import { assessAssertionScript } from '../infrastructure/ai/assertion-quality';

describe('E-05 assertion quality gate', () => {
  it('flags tautological and status-only assertions', () => {
    const tautology = assessAssertionScript(`pm.test('ok', () => { pm.expect(true).to.be.true; });`);
    expect(tautology.severity).toBe('warning');
    expect(tautology.findings.map((f) => f.code)).toContain('tautology');

    const statusOnly = assessAssertionScript(`pm.test('status', () => { pm.response.to.have.status(200); });`);
    expect(statusOnly.findings.map((f) => f.code)).toContain('status_only');
    expect(statusOnly.matchesObservedBehavior).toBe(true);
  });

  it('flags observed error status acceptance but allows strong assertions', () => {
    const errorAccept = assessAssertionScript(`pm.test('status', () => { pm.response.to.have.status(500); });`, { observedStatus: 500 });
    expect(errorAccept.findings.map((f) => f.code)).toContain('observed_error_status');

    const strong = assessAssertionScript(`pm.test('user body', () => { pm.expect(pm.response.json()).to.have.property('id'); pm.response.to.have.header('content-type'); });`);
    expect(strong.severity).toBe('ok');
    expect(strong.findings.every((f) => f.severity === 'info')).toBe(true);
  });

  it('reports no tests as an error without blocking simple tests by default', () => {
    const empty = assessAssertionScript(`console.log('no assertions');`);
    expect(empty.severity).toBe('error');
    expect(empty.findings[0].code).toBe('no_tests');

    const simple = assessAssertionScript(`pm.test('status 401', () => { pm.response.to.have.status(401); });`, { observedStatus: 200 });
    expect(simple.severity).toBe('warning');
  });
});
