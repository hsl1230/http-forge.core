import { describe, expect, it } from 'vitest';
import { findOpenApiResponseSchema, validateResponseAgainstSchema, validateResponseAgainstSpec } from '../infrastructure/contract/response-contract';

const spec = {
  openapi: '3.0.0',
  paths: {
    '/users/{id}': {
      get: {
        responses: {
          '200': {
            content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } },
          },
        },
      },
    },
  },
  components: {
    schemas: {
      User: {
        type: 'object',
        required: ['id', 'email'],
        properties: { id: { type: 'integer' }, email: { type: 'string' }, password: { type: 'string' } },
      },
    },
  },
};

describe('D-04 deterministic response-contract validation', () => {
  it('locates and validates a response against an OpenAPI schema with local refs', () => {
    const found = findOpenApiResponseSchema(spec, 'GET', '/users/{id}', 200);
    expect(found.schema).toMatchObject({ type: 'object', required: ['id', 'email'] });
    const valid = validateResponseAgainstSpec(spec, { method: 'GET', path: '/users/1', responseBody: '{"id":1,"email":"a@b.test"}' });
    expect(valid.valid).toBe(true);
    expect(valid.errors).toEqual([]);
  });

  it('reports schema-path errors and rejects invalid JSON deterministically', () => {
    const invalid = validateResponseAgainstSpec(spec, {
      method: 'GET', path: '/users/{id}',
      responseBody: { id: 'nope', password: 'secret-value' },
    });
    expect(invalid.valid).toBe(false);
    expect(invalid.errors).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: '$.id', message: expect.stringContaining('expected type') }),
      expect.objectContaining({ path: '$', message: expect.stringContaining('missing required property "email"') }),
    ]));
    expect(JSON.stringify(invalid)).not.toContain('secret-value');
    const notJson = validateResponseAgainstSchema('not-json', { type: 'object' });
    expect(notJson).toMatchObject({ valid: false, totalErrors: 1 });
  });

  it('bounds generated errors while reporting totals', () => {
    const schema = { type: 'object', properties: Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`f${i}`, { type: 'string' }])) };
    const body = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`f${i}`, i]));
    const result = validateResponseAgainstSchema(body, schema);
    expect(result.valid).toBe(false);
    expect(result.errors).toHaveLength(50);
    expect(result.truncated).toBe(true);
    expect(result.totalErrors).toBe(80);
  });
});
