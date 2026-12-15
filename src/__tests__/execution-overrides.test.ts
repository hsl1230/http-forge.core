import { describe, expect, it } from 'vitest';
import { applyOverrides } from '../runtime/execution-helpers';
import type { ExecutionRequest } from '../types/types';

const base: ExecutionRequest = {
  id: 'req-1',
  name: 'Base request',
  method: 'GET',
  url: 'https://api.example.com/old',
  headers: { Accept: 'application/json' },
  settings: { timeout: 1000, followRedirects: true },
  scripts: { preRequest: `console.log('old');` },
};

describe('applyOverrides', () => {
  it('merges headers and settings while replacing method, URL, body, and scripts', () => {
    const result = applyOverrides(base, {
      headers: { 'X-Test': 'yes' },
      query: { q: 'hello' },
      body: '{"a":1}',
      method: 'post',
      url: 'https://api.example.com/new',
      scripts: { postResponse: `pm.test('ok', () => {});` },
      settings: { timeout: 5000, strictSSL: false },
    });

    expect(result.method).toBe('POST');
    expect(result.url).toBe('https://api.example.com/new');
    expect(result.headers).toEqual({ Accept: 'application/json', 'X-Test': 'yes' });
    expect(result.query).toEqual({ q: 'hello' });
    expect(result.body).toEqual({ type: 'raw', format: 'json', content: '{"a":1}' });
    expect(result.scripts).toEqual({ postResponse: `pm.test('ok', () => {});` });
    expect(result.settings).toEqual({ timeout: 5000, followRedirects: true, strictSSL: false });
  });

  it('accepts a canonical RequestBody override without rewriting it as raw', () => {
    const result = applyOverrides(base, {
      body: {
        type: 'form-data',
        content: [{ key: 'name', value: 'test', type: 'text', enabled: true }],
      },
    });

    expect(result.body).toEqual({
      type: 'form-data',
      content: [{ key: 'name', value: 'test', type: 'text', enabled: true }],
    });
  });

  it('leaves the base request unchanged when no overrides are supplied', () => {
    const result = applyOverrides(base, {});
    expect(result).toEqual(base);
    expect(result).not.toBe(base);
  });

  it('applies a WebSocket transport override without touching the stored request', () => {
    const result = applyOverrides(base, {
      requestType: 'websocket',
      websocket: {
        protocol: 'websocket',
        messages: [{ id: 'hello', type: 'text', format: 'text', data: 'hello', enabled: true }],
        settings: { responseTimeout: 50 },
      },
    });

    expect(result.requestType).toBe('websocket');
    expect(result.websocket).toEqual({
      protocol: 'websocket',
      messages: [{ id: 'hello', type: 'text', format: 'text', data: 'hello', enabled: true }],
      settings: { responseTimeout: 50 },
    });
    expect(base.requestType).toBeUndefined();
    expect(base.websocket).toBeUndefined();
  });

  it('ignores unknown request-type overrides', () => {
    const result = applyOverrides(base, { requestType: 'grpc', websocket: [] });
    expect(result.requestType).toBeUndefined();
    expect(result.websocket).toBeUndefined();
  });
});
