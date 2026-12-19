import { describe, expect, it } from 'vitest';
import {
  applyMcpDetailProjection,
  applyMcpOutputBudget,
  mcpOutputBudget,
} from '../runtime/mcp-output-budget';

describe('B-03 MCP output budget and detail controls', () => {
  it('leaves small results unchanged', () => {
    const result = { status: 'success', data: { ok: true } };
    expect(applyMcpOutputBudget(result, 1024)).toBe(result);
  });

  it('truncates oversized results with explicit metadata instead of silently clipping', () => {
    const result = {
      status: 'success',
      summary: 'large',
      data: { body: 'x'.repeat(2000), items: Array.from({ length: 100 }, (_, i) => ({ i, text: 'y'.repeat(500) })) },
      artifacts: [],
      warnings: [],
      truncated: false,
      nextActions: [],
    };
    const bounded = applyMcpOutputBudget(result, 4096) as Record<string, unknown>;
    expect(bounded.truncated).toBe(true);
    expect(bounded.warnings).toEqual(expect.arrayContaining([expect.stringContaining('output budget')]));
    expect(Buffer.byteLength(JSON.stringify(bounded))).toBeLessThanOrEqual(4096);
    expect(mcpOutputBudget(bounded, 4096).truncated).toBe(false);
    // The input result is untouched.
    expect((result.data.body as string).length).toBe(2000);
  });

  it('projects heavy fields away for detail:summary while preserving lightweight fields', () => {
    const result = {
      status: 'success',
      summary: 'run complete',
      data: { runId: 'r1' },
      body: '{"password":"secret"}',
      headers: { Authorization: 'Bearer x' },
      results: [{ name: 'a' }, { name: 'b' }],
      artifacts: [],
      warnings: [],
      truncated: false,
      nextActions: [],
    };
    const projected = applyMcpDetailProjection(result, 'summary') as Record<string, unknown>;
    expect(projected.status).toBe('success');
    expect(projected.data).toEqual({ runId: 'r1' });
    expect(projected.truncated).toBe(true);
    expect(projected.results).toMatchObject({ omitted: true, total: 2 });
    expect(projected.body).toMatchObject({ omitted: true });
    expect(JSON.stringify(projected)).not.toContain('secret');
    expect(applyMcpDetailProjection(result, undefined)).toBe(result);
  });
});
