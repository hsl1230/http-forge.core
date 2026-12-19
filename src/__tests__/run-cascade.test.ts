import { describe, expect, it } from 'vitest';
import { classifyRunFailures, type RunDiagnosticResult } from '../infrastructure/analysis/run-diagnostics';
import { buildRunCascadeGroups } from '../infrastructure/analysis/run-cascade';
import type { TestSuite } from '../infrastructure/test-suite/interfaces';

function requestNode(id: string, name: string, url: string, postScript = '', headers: Record<string, string> = {}) {
  return {
    type: 'request',
    request: {
      requestId: id,
      name,
      embeddedRequest: {
        id,
        name,
        url,
        headers: Object.entries(headers).map(([key, value]) => ({ key, value, enabled: true })),
        scripts: postScript ? { postResponse: postScript } : {},
      },
    },
  };
}

function suite(): TestSuite {
  return {
    id: 's1', name: 'Auth chain', description: '', nodes: [
      requestNode('login', 'Login', 'https://example.test/login', "pm.environment.set('token', 'value');"),
      requestNode('profile', 'Get profile', 'https://example.test/profile', '', { Authorization: 'Bearer {{token}}' }),
      requestNode('orders', 'List orders', 'https://example.test/orders?access={{token}}'),
    ], config: { iterations: 1 } as never, createdAt: 0, updatedAt: 0,
  } as unknown as TestSuite;
}

function results(): RunDiagnosticResult[] {
  return [
    { requestId: 'login', name: 'Login', passed: false, iteration: 1, status: 401 },
    { requestId: 'profile', name: 'Get profile', passed: false, iteration: 1, status: 403, request: { url: 'https://example.test/profile', headers: { Authorization: 'Bearer {{token}}' } } },
    { requestId: 'orders', name: 'List orders', passed: false, iteration: 1, status: 403, request: { url: 'https://example.test/orders?access={{token}}' } },
  ];
}

describe('A-07 cross-request cascade grouping', () => {
  it('groups downstream failures under the login root cause and keeps original failures', () => {
    const input = results();
    const classifications = classifyRunFailures(input);
    const groups = buildRunCascadeGroups({ results: input, classifications, suite: suite() });

    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      rootRequestId: 'login',
      rootRequestName: 'Login',
      rootCategory: 'auth',
      confidence: 'high',
      originalFailureCount: 3,
    });
    expect(groups[0].members.map((m) => m.requestId)).toEqual(['profile', 'orders']);
    expect(groups[0].dependencies.map((d) => d.variable)).toEqual(['token', 'token']);
    expect(groups[0].dependencies[0].evidence).toEqual(expect.arrayContaining(['variable:{{token}}']));
    // Original flat failures remain available for expansion.
    expect(classifications).toHaveLength(3);
    expect(input.map((r) => r.requestId)).toEqual(['login', 'profile', 'orders']);
  });

  it('leaves ambiguous producers ungrouped rather than guessing', () => {
    const suiteWithTwoProducers = {
      ...suite(),
      nodes: [
        requestNode('login', 'Login A', 'https://example.test/login', "pm.environment.set('token', 'a');"),
        requestNode('login2', 'Login B', 'https://example.test/login2', "pm.environment.set('token', 'b');"),
        requestNode('profile', 'Get profile', 'https://example.test/profile', '', { Authorization: 'Bearer {{token}}' }),
      ],
    } as unknown as TestSuite;
    const input: RunDiagnosticResult[] = [
      { requestId: 'login', name: 'Login A', passed: false, iteration: 1, status: 401 },
      { requestId: 'login2', name: 'Login B', passed: false, iteration: 1, status: 401 },
      { requestId: 'profile', name: 'Get profile', passed: false, iteration: 1, status: 403, request: { headers: { Authorization: 'Bearer {{token}}' } } },
    ];
    const classifications = classifyRunFailures(input);
    expect(buildRunCascadeGroups({ results: input, classifications, suite: suiteWithTwoProducers })).toEqual([]);
  });

  it('returns no groups without suite dependency data', () => {
    const input = results();
    const classifications = classifyRunFailures(input);
    expect(buildRunCascadeGroups({ results: input, classifications })).toEqual([]);
  });
});
