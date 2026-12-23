import { describe, expect, it } from 'vitest';
import { createRunDiagnosisNarrative } from '../infrastructure/analysis/run-diagnosis-narrative';

describe('createRunDiagnosisNarrative', () => {
  it('bounds provider text and recommendation count', async () => {
    const narrative = await createRunDiagnosisNarrative({
      complete: async () => JSON.stringify({
        summary: 's'.repeat(2000),
        recommendations: Array.from({ length: 8 }, (_, index) => `item-${index}-${'x'.repeat(400)}`),
      }),
    }, [{ category: 'server', confidence: 'high', reasonCode: 'HTTP_SERVER_FAILURE', failureCount: 2 }]);

    expect(narrative?.summary.length).toBeLessThanOrEqual(1200);
    expect(narrative?.recommendations).toHaveLength(5);
    expect(narrative?.recommendations[0].length).toBeLessThanOrEqual(300);
  });

  it('returns null for malformed provider output', async () => {
    const narrative = await createRunDiagnosisNarrative({ complete: async () => 'not json' }, []);
    expect(narrative).toBeNull();
  });
});
