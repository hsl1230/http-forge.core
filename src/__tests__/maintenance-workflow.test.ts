import { describe, expect, it } from 'vitest';
import { runMaintenanceWorkflow } from '../infrastructure/maintenance/maintenance-workflow';

describe('F-01/F-02 maintenance workflow', () => {
  it('produces a reviewable action plan and applies nothing automatically', () => {
    const report = runMaintenanceWorkflow({
      staleEndpointIds: ['ep-1'],
      suites: [{ id: 's1', name: 'Smoke', currentContent: 'a\nb\nc\n', derivedFrom: ['ep-1'] }],
      baseContent: { s1: 'a\nb\nc\n' },
      regeneratedContent: { s1: 'a\nnew\nc\n' },
    });
    expect(report.writeAllowed).toBe(false);
    expect(report.actionPlan).toEqual([{
      suiteId: 's1', suiteName: 'Smoke', endpointIds: ['ep-1'], hasConflicts: false,
    }]);
    expect(report.proposals[0].changed).toBe(true);
    expect(report.actions[0].canApply).toBe(true);
    expect(report.actions[0].mergedContent).toContain('new');
  });

  it('blocks automatic application when user edits overlap regeneration', () => {
    const report = runMaintenanceWorkflow({
      staleEndpointIds: ['ep-1'],
      suites: [{ id: 's1', name: 'Smoke', currentContent: 'a\nuser\nc\n', derivedFrom: ['ep-1'] }],
      baseContent: { s1: 'a\nb\nc\n' },
      regeneratedContent: { s1: 'a\nnew\nc\n' },
    });
    expect(report.conflicts).toBe(1);
    expect(report.actions[0].hasConflicts).toBe(true);
    expect(report.actions[0].canApply).toBe(false);
    expect(report.actions[0].mergedContent).toBeUndefined();
    expect(report.writeAllowed).toBe(false);
  });
});
