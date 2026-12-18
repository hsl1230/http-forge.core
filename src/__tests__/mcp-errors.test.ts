import { describe, expect, it } from 'vitest';
import { getMcpErrorCode, McpToolError } from '../runtime/mcp-errors';
import { McpRunStore } from '../runtime/mcp-run-store';

describe('MCP stable error codes', () => {
  it('preserves explicit codes and classifies legacy validation/not-found errors', () => {
    expect(getMcpErrorCode(new McpToolError('PROVIDER_UNAVAILABLE', 'provider unavailable'))).toBe('PROVIDER_UNAVAILABLE');
    expect(getMcpErrorCode(new Error('Bad request: invalid input'))).toBe('VALIDATION');
    expect(getMcpErrorCode(new Error('Request not found'))).toBe('NOT_FOUND');
    expect(getMcpErrorCode(new Error('unexpected failure'))).toBe('INTERNAL');
  });

  it('returns a stable NOT_FOUND code for expired or missing run IDs', () => {
    const store = new McpRunStore();
    try {
      store.require('missing-run');
      throw new Error('expected run lookup to fail');
    } catch (error) {
      expect(getMcpErrorCode(error)).toBe('NOT_FOUND');
    }
  });
});
