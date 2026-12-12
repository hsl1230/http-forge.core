import { describe, expect, it } from 'vitest';
import { generateCollectionDocs } from '../../infrastructure/docs/collection-docs-generator';
import type { Collection } from '../../types/collection';

const collection: Collection = {
  id: 'col-1',
  name: 'Payments API',
  description: 'Payment endpoints',
  items: [
    {
      type: 'folder',
      id: 'folder-1',
      name: 'Payments',
      items: [
        {
          type: 'request',
          id: 'req-1',
          name: 'Create payment',
          method: 'POST',
          url: '{{baseUrl}}/payments',
          description: 'Create a payment',
          headers: [{ key: 'Content-Type', value: 'application/json', enabled: true }],
          query: [{ key: 'dryRun', value: 'true', enabled: true }],
          body: { type: 'raw', format: 'json', content: '{"amount": 10}' },
        },
      ],
    },
    {
      type: 'request',
      id: 'req-2',
      name: 'Health',
      method: 'GET',
      url: '{{baseUrl}}/health',
    },
  ],
};

describe('generateCollectionDocs', () => {
  it('creates an index and one page per request', () => {
    const bundle = generateCollectionDocs(collection);
    expect(bundle.files.map((file) => file.path)).toEqual([
      'index.html',
      'requests/create-payment.html',
      'requests/health.html',
    ]);
  });

  it('renders request details and escapes HTML', () => {
    const bundle = generateCollectionDocs(collection);
    const page = bundle.files.find((file) => file.path === 'requests/create-payment.html')!;

    expect(page.content).toContain('POST');
    expect(page.content).toContain('{{baseUrl}}/payments');
    expect(page.content).toContain('Content-Type');
    expect(page.content).toContain('dryRun');
    expect(page.content).toContain('&quot;amount&quot;');
    expect(page.content).toContain('Payments / Create payment');
  });

  it('includes the optional generated timestamp only when provided', () => {
    const without = generateCollectionDocs(collection).files[0].content;
    const withTimestamp = generateCollectionDocs(collection, {
      generatedAt: '2026-12-07T00:00:00.000Z',
    }).files[0].content;

    expect(without).not.toContain('Generated 2026-12-07');
    expect(withTimestamp).toContain('Generated 2026-12-07T00:00:00.000Z');
  });
});
