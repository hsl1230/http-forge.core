/**
 * Mock Server Tests
 *
 * Verifies collection-derived routes, AI route generation with a deterministic
 * fallback, and the live server's method/path matching.
 */

import { describe, expect, it, vi } from 'vitest';
import {
  buildMockRoutesFromCollection,
  createMockServer,
  generateMockResponses,
  generateMockRoutesFromIntent,
  type MockRoute,
} from '../infrastructure/mock/mock-server';
import type { Collection } from '../types/collection';
import type { IAiProvider } from '../infrastructure/ai/ai-provider';

function makeCollection(): Collection {
  return {
    id: 'c1',
    name: 'Users',
    items: [
      {
        type: 'folder',
        id: 'f1',
        name: 'Users',
        items: [
          {
            type: 'request',
            id: 'r1',
            name: 'Create user',
            method: 'POST',
            url: 'https://api.example.com/users',
            body: { type: 'raw', format: 'json', content: '{"name":"Ada"}' },
          },
          {
            type: 'request',
            id: 'r2',
            name: 'List users',
            method: 'GET',
            url: 'https://api.example.com/users',
          },
        ],
      },
    ],
  };
}

describe('buildMockRoutesFromCollection', () => {
  it('derives routes from requests and keeps JSON request bodies as responses', () => {
    const routes = buildMockRoutesFromCollection(makeCollection());

    expect(routes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: 'POST',
          path: '/users',
          body: { name: 'Ada' },
        }),
        expect.objectContaining({ method: 'GET', path: '/users' }),
      ])
    );
    expect(routes).toHaveLength(2);
  });

  it('strips a template base URL variable and query string from the path', () => {
    const routes = buildMockRoutesFromCollection({
      id: 'c2',
      name: 'Templates',
      items: [
        {
          type: 'request',
          id: 'r1',
          name: 'Get user',
          method: 'GET',
          url: '{{base_url}}/users/1?expand=true',
        },
      ],
    });
    expect(routes[0].path).toBe('/users/1');
  });
});

describe('generateMockRoutesFromIntent', () => {
  it('parses a JSON route array from the AI and normalizes paths', async () => {
    const provider: IAiProvider = {
      complete: vi.fn().mockResolvedValue(
        '```json\n[{"method":"get","path":"users/{id}","status":200,"body":{"id":1}}]\n```'
      ),
    };

    const routes = await generateMockRoutesFromIntent(provider, 'A users API');
    expect(routes).toEqual([
      expect.objectContaining({ method: 'GET', path: '/users/:id', status: 200 }),
    ]);
  });

  it('returns no routes when the AI fails', async () => {
    const provider: IAiProvider = {
      complete: vi.fn().mockRejectedValue(new Error('down')),
    };
    expect(await generateMockRoutesFromIntent(provider, 'anything')).toEqual([]);
  });
});

describe('generateMockResponses', () => {
  it('falls back to a deterministic body when AI output is missing', async () => {
    const provider: IAiProvider = {
      complete: vi.fn().mockResolvedValue('not json'),
    };
    const routes = await generateMockResponses(provider, [
      { method: 'GET', path: '/health' },
    ]);
    expect(routes).toHaveLength(1);
    expect(routes[0]).toMatchObject({ method: 'GET', path: '/health', status: 200 });
    expect(routes[0].body).toEqual(
      expect.objectContaining({ endpoint: '/health' })
    );
  });
});

describe('createMockServer', () => {
  async function fetchJson(
    url: string,
    init?: RequestInit
  ): Promise<{ status: number; body: unknown }> {
    const response = await fetch(url, init);
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  it('serves matching routes and 404s unknown paths', async () => {
    const routes: MockRoute[] = [
      { method: 'GET', path: '/users/:id', status: 200, body: { id: 1 } },
    ];
    const server = await createMockServer({ routes, port: 0 });

    try {
      const hit = await fetchJson(`${server.url}/users/42`);
      expect(hit.status).toBe(200);
      expect(hit.body).toEqual({ id: 1 });

      const miss = await fetchJson(`${server.url}/missing`);
      expect(miss.status).toBe(404);
    } finally {
      await server.close();
    }
  });

  it('answers CORS preflight with 204 and CORS headers', async () => {
    const server = await createMockServer({ routes: [], port: 0 });
    try {
      const response = await fetch(`${server.url}/anything`, { method: 'OPTIONS' });
      expect(response.status).toBe(204);
      expect(response.headers.get('access-control-allow-origin')).toBe('*');
    } finally {
      await server.close();
    }
  });
});
