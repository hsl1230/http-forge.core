/**
 * Response Assertion Generator Tests
 *
 * Verifies that generated post-response scripts assert only observed facts
 * (status, content type, body shape) and that the output is deterministic.
 */

import { describe, expect, it } from 'vitest';
import { generateAssertionsFromResponse } from '../infrastructure/analysis/response-assertions';

describe('generateAssertionsFromResponse', () => {
  it('returns empty when the sample has nothing to assert', () => {
    expect(generateAssertionsFromResponse({})).toBe('');
  });

  it('asserts the observed status code', () => {
    const script = generateAssertionsFromResponse({ status: 201 });
    expect(script).toContain('pm.response.to.have.status(201)');
  });

  it('asserts JSON content type and object shape', () => {
    const script = generateAssertionsFromResponse({
      status: 200,
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({ id: 1, name: 'Ada', active: true, tags: [] }),
    });

    expect(script).toContain('Content-Type is JSON');
    expect(script).toContain('const json = pm.response.json();');
    expect(script).toContain('json["id"]');
    expect(script).toContain('is a number');
    expect(script).toContain('is a string');
    expect(script).toContain('is a boolean');
    expect(script).toContain('is an array');
  });

  it('asserts array responses and the first element shape', () => {
    const script = generateAssertionsFromResponse({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify([{ id: 7, title: 'Hello' }]),
    });

    expect(script).toContain('Response body is an array');
    expect(script).toContain('json[0]["id"]');
  });

  it('ignores non-JSON bodies but still asserts status', () => {
    const script = generateAssertionsFromResponse({
      status: 204,
      contentType: 'text/plain',
      body: 'ok',
    });
    expect(script).toContain('status(204)');
    expect(script).not.toContain('pm.response.json()');
  });

  it('is deterministic for the same sample', () => {
    const sample = {
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ z: 1, a: 'x', m: null }),
    };
    expect(generateAssertionsFromResponse(sample)).toBe(
      generateAssertionsFromResponse(sample)
    );
  });
});
