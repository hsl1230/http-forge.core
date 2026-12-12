/**
 * REST Client single-file rendering.
 *
 * The folder export writes one `.http` per request; the single-file renderer
 * backs the CLI runner's "Export as REST Client" download. Both must render the
 * same request blocks, in file order.
 */

import { describe, it, expect } from 'vitest';
import type { Collection } from '../types/collection';
import { renderCollectionAsRestClient } from '../infrastructure/import-export/rest-client-export';

const COLLECTION: Collection = {
    id: 'demo',
    name: 'Demo API',
    items: [
        {
            type: 'request',
            id: 'list-pets',
            name: 'List pets',
            method: 'GET',
            url: 'https://api.example.com/pets',
            headers: [
                { key: 'Accept', value: 'application/json' },
                { key: 'X-Disabled', value: 'nope', enabled: false },
            ],
            query: [{ key: 'limit', value: '10' }],
        },
        {
            type: 'folder',
            id: 'users',
            name: 'Users',
            items: [
                {
                    type: 'request',
                    id: 'create-user',
                    name: 'Create user',
                    method: 'POST',
                    url: 'https://api.example.com/users',
                    body: { type: 'raw', format: 'json', content: '{"name":"Ada"}' },
                },
            ],
        },
    ],
};

describe('renderCollectionAsRestClient', () => {
    it('renders nested requests as ordered REST Client blocks', () => {
        const output = renderCollectionAsRestClient(COLLECTION);

        expect(output).toContain('### Demo API / List pets');
        expect(output).toContain('GET https://api.example.com/pets?limit=10');
        expect(output).toContain('Accept: application/json');
        expect(output).toContain('### Demo API / Create user');
        expect(output).toContain('POST https://api.example.com/users');
        expect(output).toContain('{"name":"Ada"}');
    });

    it('skips disabled headers and keeps depth-first order', () => {
        const output = renderCollectionAsRestClient(COLLECTION);

        expect(output).not.toContain('X-Disabled');
        expect(output.indexOf('List pets')).toBeLessThan(output.indexOf('Create user'));
        expect(output.split('### ')).toHaveLength(3);
    });
});
