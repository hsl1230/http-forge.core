import { describe, expect, it } from 'vitest';
import { ScriptExecutor } from '../infrastructure/script/script-executor';

/**
 * Post-response scripts must expose variables written with pm.variables.set()
 * even when the request has no pre-request script (the cross-request session
 * channel the VS Code request tester and CLI runner rely on).
 */
describe('post-response variable writes', () => {
  it('reports pm.variables.set() writes without a pre-request phase', async () => {
    const executor = new ScriptExecutor();
    const session = executor.createRequestSession({
      request: { url: 'https://example.com/login', method: 'GET' },
      variables: {},
      environmentVariables: {},
      globals: {},
      collectionVariables: {},
      info: { eventName: 'prerequest', requestName: 'login', requestId: 'r1' }
    });

    const result = await session.executePostResponse(
      [{ code: "pm.variables.set('actionURL', '/as/abc/resume');", filename: 'post-response.js' }],
      {
        executedRequest: { url: 'https://example.com/login', method: 'GET', headers: {}, body: { type: 'none', content: null }, params: {}, query: {} },
        response: {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
          body: '{"actionURL":"/as/abc/resume"}',
          time: 10,
          responseTime: 10,
          responseSize: 30,
          cookies: []
        }
      } as any
    );

    expect(result.requestLocalWrites?.actionURL).toBe('/as/abc/resume');
  });
});
