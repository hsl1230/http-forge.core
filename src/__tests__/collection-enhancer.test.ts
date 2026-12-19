/**
 * AI Collection Enhancer Tests
 *
 * Verifies enhanceCollection applies body examples and test scripts across
 * batches, tolerates invalid AI output, and handles provider failures.
 */

import { describe, expect, it, vi } from 'vitest';
import {
    applyStructuralSuggestions,
    enhanceCollection,
    suggestStructuralImprovements,
} from '../infrastructure/analysis/collection-enhancer';
import type { Collection, CollectionFolderItem, CollectionRequestItem, ICollectionService } from '../types/collection';
import type { IAiProvider } from '../infrastructure/ai/ai-provider';

function makeCollection(): Collection {
    return {
        id: 'c1',
        name: 'Users API',
        items: [
            {
                type: 'request',
                id: 'r1',
                name: 'Create User',
                method: 'POST',
                url: 'https://api.example.com/users',
                body: { type: 'raw', format: 'json', content: '{"name":"placeholder"}' },
            },
            {
                type: 'folder',
                id: 'f1',
                name: 'Auth',
                items: [
                    {
                        type: 'request',
                        id: 'r2',
                        name: 'Login',
                        method: 'POST',
                        url: 'https://api.example.com/login',
                        body: { type: 'raw', format: 'json', content: '{"email":"x"}' },
                    },
                ],
            },
        ],
    };
}

function mockService(): ICollectionService {
    // In-memory collections are already fully loaded: no lazy hydration needed.
    return { saveCollection: vi.fn(), getRequestDetail: () => undefined } as unknown as ICollectionService;
}

describe('enhanceCollection', () => {
    it('applies AI body examples and test scripts to all requests', async () => {
        const provider: IAiProvider = {
            complete: vi.fn().mockResolvedValue(
                JSON.stringify([
                    { id: 'r1', body: '{"name":"Alice"}', testScript: 'pm.test("status is 201", () => pm.response.to.have.status(201));' },
                    { id: 'r2', body: '{"email":"a@b.com"}', testScript: 'pm.test("status is 200", () => pm.response.to.have.status(200));' },
                ])
            ),
        };
        const service = mockService();
        const collection = makeCollection();

        await enhanceCollection(collection, service, provider);

        expect(service.saveCollection).toHaveBeenCalledWith(collection);

        const r1 = collection.items[0] as { body: { content: string }; scripts?: { postResponse?: string } };
        expect(r1.body.content).toBe('{"name":"Alice"}');
        expect(r1.scripts?.postResponse).toContain('pm.test');

        const folder = collection.items[1] as { items: Array<{ scripts?: { postResponse?: string }; body: { content: string } }> };
        const r2 = folder.items[0];
        expect(r2.body.content).toBe('{"email":"a@b.com"}');
        expect(r2.scripts?.postResponse).toContain('pm.test');
    });

    it('keeps an existing post-response script (does not overwrite)', async () => {
        const provider: IAiProvider = {
            complete: vi.fn().mockResolvedValue(
                JSON.stringify([{ id: 'r1', body: '{"name":"Bob"}', testScript: 'pm.test("fresh")' }])
            ),
        };
        const collection = makeCollection();
        const r1 = collection.items[0] as { scripts?: { postResponse?: string } };
        r1.scripts = { postResponse: 'pm.test("existing script")' };

        await enhanceCollection(collection, mockService(), provider);
        expect(r1.scripts.postResponse).toBe('pm.test("existing script")');
    });

    it('tolerates malformed AI JSON without crashing', async () => {
        const provider: IAiProvider = { complete: vi.fn().mockResolvedValue('not json at all') };
        const collection = makeCollection();
        await expect(enhanceCollection(collection, mockService(), provider)).resolves.toBeUndefined();
    });

    it('skips invalid JSON bodies but still saves', async () => {
        const provider: IAiProvider = {
            complete: vi.fn().mockResolvedValue(JSON.stringify([{ id: 'r1', body: '{broken', testScript: 'pm.test("x")' }])),
        };
        const collection = makeCollection();
        const r1 = collection.items[0] as { body: { content: string }; scripts?: { postResponse?: string } };
        const original = r1.body.content;

        await enhanceCollection(collection, mockService(), provider);
        expect(r1.body.content).toBe(original); // invalid JSON not applied
        expect(r1.scripts?.postResponse).toBe('pm.test("x")');
    });

    it('continues past a provider failure batch', async () => {
        const provider: IAiProvider = {
            complete: vi
                .fn()
                .mockRejectedValueOnce(new Error('network error'))
                .mockResolvedValueOnce(JSON.stringify([{ id: 'r1', body: '{"name":"Carol"}', testScript: 'pm.test("ok")' }])),
        };
        const collection = makeCollection();
        const service = mockService();

        await enhanceCollection(collection, service, provider);
        // First batch (r1) failed but the batch is non-fatal; saveCollection still ran.
        expect(service.saveCollection).toHaveBeenCalledWith(collection);
    });

    it('does nothing when the collection has no requests', async () => {
        const provider: IAiProvider = { complete: vi.fn() };
        const service = mockService();
        const empty: Collection = { id: 'e', name: 'Empty', items: [] };

        await enhanceCollection(empty, service, provider);
        expect(provider.complete).not.toHaveBeenCalled();
        expect(service.saveCollection).not.toHaveBeenCalled();
    });
});

describe('structural improvements', () => {
    function request(
        id: string,
        name: string,
        method: string,
        url: string
    ): CollectionRequestItem {
        return { type: 'request', id, name, method, url };
    }

    it('renames duplicate request names to a unique name', () => {
        const collection: Collection = {
            id: 'c1',
            name: 'Users',
            items: [
                request('r1', 'Get User', 'GET', 'https://api.example.com/users/1'),
                request('r2', 'Get User', 'GET', 'https://api.example.com/users/2'),
            ],
        };

        const duplicate = suggestStructuralImprovements(collection).find(
            (suggestion) => suggestion.type === 'duplicate'
        );
        expect(duplicate).toMatchObject({
            targetId: 'r2',
            proposedValue: 'Get User (2)',
        });

        const result = applyStructuralSuggestions(collection, [duplicate!]);
        expect(result.applied).toBe(1);
        expect((collection.items[1] as CollectionRequestItem).name).toBe('Get User (2)');
    });

    it('removes empty folders', () => {
        const collection: Collection = {
            id: 'c1',
            name: 'Users',
            items: [{ type: 'folder', id: 'f1', name: 'Empty', items: [] }],
        };

        const removal = suggestStructuralImprovements(collection).find(
            (suggestion) => suggestion.type === 'remove'
        );
        expect(removal?.targetId).toBe('f1');

        const result = applyStructuralSuggestions(collection, [removal!]);
        expect(result.applied).toBe(1);
        expect(collection.items).toHaveLength(0);
    });

    it('merges requests that hit the same method and URL', () => {
        const collection: Collection = {
            id: 'c1',
            name: 'Users',
            items: [
                request('r1', 'List Users', 'GET', 'https://api.example.com/users'),
                request('r2', 'List Users Copy', 'GET', 'https://api.example.com/users'),
            ],
        };

        const merge = suggestStructuralImprovements(collection).find(
            (suggestion) => suggestion.type === 'merge'
        );
        expect(merge).toMatchObject({ targetId: 'r2', proposedValue: 'r1' });

        const result = applyStructuralSuggestions(collection, [merge!]);
        expect(result.applied).toBe(1);
        expect(collection.items.map((item) => item.id)).toEqual(['r1']);
    });

    it('groups root-level requests into a folder by URL segment', () => {
        const collection: Collection = {
            id: 'c1',
            name: 'Shop',
            items: [
                request('r1', 'Create order', 'POST', 'https://api.example.com/orders'),
                request('r2', 'Get order', 'GET', 'https://api.example.com/orders/1'),
                request('r3', 'Delete order', 'DELETE', 'https://api.example.com/orders/2'),
            ],
        };

        const moves = suggestStructuralImprovements(collection).filter(
            (suggestion) => suggestion.type === 'move'
        );
        expect(moves).toHaveLength(3);
        expect(moves.every((move) => move.targetFolder === 'Orders')).toBe(true);

        const result = applyStructuralSuggestions(collection, moves);
        expect(result.applied).toBe(3);
        expect(collection.items).toHaveLength(1);
        const folder = collection.items[0] as CollectionFolderItem;
        expect(folder).toMatchObject({ type: 'folder', name: 'Orders' });
        expect(folder.items?.map((item) => item.id).sort()).toEqual(['r1', 'r2', 'r3']);
    });

    it('reorders requests in a folder by name', () => {
        const collection: Collection = {
            id: 'c1',
            name: 'Shop',
            items: [
                {
                    type: 'folder',
                    id: 'f1',
                    name: 'Orders',
                    items: [
                        request('r3', 'C', 'GET', 'https://api.example.com/c'),
                        request('r1', 'A', 'GET', 'https://api.example.com/a'),
                        request('r2', 'B', 'GET', 'https://api.example.com/b'),
                    ],
                },
            ],
        };

        const reorder = suggestStructuralImprovements(collection).find(
            (suggestion) => suggestion.type === 'reorder'
        );
        expect(reorder?.targetId).toBe('f1');
        expect(reorder?.order).toEqual(['r1', 'r2', 'r3']);

        const result = applyStructuralSuggestions(collection, [reorder!]);
        expect(result.applied).toBe(1);
        const folder = collection.items[0] as CollectionFolderItem;
        expect(folder.items?.map((item) => item.id)).toEqual(['r1', 'r2', 'r3']);
    });

    it('normalizes irregular whitespace in request names', () => {
        const collection: Collection = {
            id: 'c1',
            name: 'Users',
            items: [request('r1', '  Get   User  ', 'GET', 'https://api.example.com/users/1')],
        };

        const rename = suggestStructuralImprovements(collection).find(
            (suggestion) => suggestion.type === 'rename'
        );
        expect(rename).toMatchObject({
            targetId: 'r1',
            proposedValue: 'Get User',
        });

        applyStructuralSuggestions(collection, [rename!]);
        expect((collection.items[0] as CollectionRequestItem).name).toBe('Get User');
    });
});
