import { describe, expect, it } from 'vitest';
import { redactMcpResult } from '../runtime/mcp-result-redaction';
import { dispatchGenericTool } from '../runtime/mcp-dispatcher';
import { GENERIC_TOOL_NAMES } from '../runtime/mcp-tool-names';
import { McpRunStore } from '../runtime/mcp-run-store';
import type { McpDispatchServices } from '../runtime/mcp-handlers/types';

describe('C-01 MCP result-boundary redaction', () => {
  it('redacts headers, query, bodies, environment variables and response excerpts', () => {
    const input = {
      requestHeaders: { Authorization: 'Bearer header-secret', Accept: 'application/json' },
      query: { access_token: 'query-secret', limit: '10' },
      body: { password: 'body-secret', user: 'ada' },
      responseBody: '{"refresh_token":"response-secret","name":"ada"}',
      variables: { API_TOKEN: 'env-secret', BASE_URL: 'https://example.test' },
      cookies: [{ name: 'session_id', value: 'cookie-secret' }],
      url: 'https://example.test/users?token=url-secret',
    };

    const output = redactMcpResult(input);
    const text = JSON.stringify(output);
    for (const secret of [
      'header-secret', 'query-secret', 'body-secret',
      'response-secret', 'env-secret', 'cookie-secret', 'url-secret',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(output.requestHeaders.Accept).toBe('application/json');
    expect(output.query.limit).toBe('10');
    expect(output.body.user).toBe('ada');
    expect(output.variables.BASE_URL).toBe('https://example.test');
    expect(output.body.password).toBe('***');
    // The caller's execution-side object keeps the real values.
    expect(input.body.password).toBe('body-secret');
    expect(input.requestHeaders.Authorization).toBe('Bearer header-secret');
  });

  it('redacts result shapes returned by the shared dispatcher', async () => {
    const collection = {
      id: 'c1',
      name: 'Demo',
      items: [{ type: 'request', id: 'r1', name: 'ignored', method: 'GET', url: 'https://example.test' }],
    } as never;
    const services = {
      collection: {
        getAllCollections: () => [collection],
        getCollection: () => collection,
      } as unknown as McpDispatchServices['collection'],
      testSuite: {} as McpDispatchServices['testSuite'],
      environmentConfig: {} as McpDispatchServices['environmentConfig'],
      resultStorage: {} as McpDispatchServices['resultStorage'],
    } as McpDispatchServices;
    const result = await dispatchGenericTool(
      GENERIC_TOOL_NAMES.runRequest,
      { collection: 'Demo', request: 'ignored' },
      services,
      new McpRunStore(),
      {
        runRequest: async () => ({
          request: 'ignored',
          status: 200,
          body: '{"password":"dispatcher-secret"}',
          headers: { Authorization: 'Bearer dispatch-header-secret' },
        }),
        runFolder: async () => ({}),
        runCollection: async () => ({}),
        runSuite: async () => ({}),
      },
    );
    const text = JSON.stringify(result);
    expect(text).not.toContain('dispatcher-secret');
    expect(text).not.toContain('dispatch-header-secret');
    expect(text).toContain('***');
  });
});
