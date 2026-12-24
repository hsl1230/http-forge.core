/**
 * Request and script management tool handlers.
 */

import { GENERIC_TOOL_NAMES } from '../mcp-tool-schemas';
import { withMcpResultEnvelope } from '../mcp-result-envelope';
import type { CollectionFolderItem, CollectionRequestItem } from '../../types/collection';
import { validateJavaScript } from '../../infrastructure/ai/proposals/validators';
import { enumerateFolders, flattenRequests, hydrateRequest, badRequest } from './helpers';
import { McpToolError } from '../mcp-errors';
import { resolveCollectionByLabel, resolveRequestByLabel } from './helpers';
import {
  assertPreviewFresh,
  buildDeletePreview,
  buildPreview,
  previewHashOf,
  recordAppliedMutation,
  stateFingerprint,
  validationFromErrors,
} from './mutation-preview';
import type { McpToolHandler } from './types';

export const requestHandlers: McpToolHandler[] = [
  {
    toolNames: [GENERIC_TOOL_NAMES.createRequest],
    async handle({ args, services, collections }) {
      const col = resolveCollectionByLabel(args.collection, collections);
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) throw badRequest('"name" is required');
      const method = (typeof args.method === 'string' ? args.method.toUpperCase() : 'GET') as 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
      const url = typeof args.url === 'string' ? args.url : '';
      if (!url) throw badRequest('"url" is required');
      // Resolve optional folder
      let parentId: string | undefined;
      if (typeof args.folder === 'string' && args.folder.trim()) {
        const fq = args.folder.toLowerCase();
        const folderMeta = enumerateFolders(col).find(
          (f) => f.folderPath === args.folder || f.folderPath.toLowerCase() === fq
        );
        if (folderMeta) {
          parentId = folderMeta.folderId;
        }
      }
      const opts: import('../../types/collection').CreateRequestOptions = {
        collectionId: col.id,
        parentId,
        name,
        method,
        url,
        headers: undefined,
        body: args.body ? { type: 'raw', format: 'json', content: String(args.body) } : undefined,
        description: typeof args.description === 'string' ? args.description : undefined,
      };
      const req = await services.collection.createRequest(opts);
      return {
        id: req.id,
        name: req.name,
        created: true,
        collection: col.name,
        hint: 'Request created. Call run_request to execute it, or set_request_script to add pre-request/post-response scripts.',
      };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.updateRequest],
    async handle({ args, services, collections }) {
      const col = resolveCollectionByLabel(args.collection, collections);
      const req = resolveRequestByLabel(args.request, col);
      const updates: Partial<import('../../types/collection').CollectionRequestItem> = {};
      if (typeof args.name === 'string') updates.name = args.name;
      if (typeof args.method === 'string') updates.method = args.method.toUpperCase() as any;
      if (typeof args.url === 'string') updates.url = args.url;
      if (args.headers && typeof args.headers === 'object' && !Array.isArray(args.headers)) {
        updates.headers = Object.entries(args.headers).map(([name, value]) => ({ name, value: String(value), enabled: true })) as any;
      }
      if (typeof args.body === 'string') updates.body = { type: 'raw', format: 'json', content: args.body };
      if (typeof args.description === 'string') updates.description = args.description;
      const dryRun = args.dryRun === true;
      const target = { collection: col.name, request: req.name };
      const detail = hydrateRequest(services, col.id, req);
      const hashParts = ['update_request', col.id, req.id, updates, stateFingerprint(detail)];

      if (dryRun) {
        const before: Record<string, unknown> = {};
        const after: Record<string, unknown> = {};
        for (const key of Object.keys(updates) as Array<keyof typeof updates>) {
          before[key] = (detail as unknown as Record<string, unknown>)[key];
          after[key] = updates[key];
        }
        return withMcpResultEnvelope(buildPreview({
          target,
          before,
          after,
          hashParts,
        }), {
          summary: `Preview only: update_request would change request "${req.name}". No changes were written.`,
          artifacts: [],
          warnings: [],
          truncated: false,
          nextActions: [],
        });
      }

      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, { tool: 'update_request', collectionId: col.id, requestId: req.id, target: req.name });
      await services.collection.updateRequest(col.id, req.id, updates);
      await recordAppliedMutation(services, { tool: 'update_request', collectionId: col.id, requestId: req.id, target: req.name }, previewHash, typeof args.previewHash === 'string' && args.previewHash === previewHash);
      return withMcpResultEnvelope({ updated: true, request: req.name }, {
        summary: `Updated request "${req.name}".`,
        artifacts: [],
        warnings: [],
        truncated: false,
        nextActions: [],
      });
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.deleteRequest],
    async handle({ args, services, collections }) {
      const col = resolveCollectionByLabel(args.collection, collections);
      const req = resolveRequestByLabel(args.request, col);
      const target = { collection: col.name, request: req.name };
      const hashParts = ['delete_request', col.id, req.id, req.name, stateFingerprint(hydrateRequest(services, col.id, req))];
      const previewHash = previewHashOf(hashParts);
      const audit = { tool: 'delete_request', collectionId: col.id, requestId: req.id, target: req.name };

      if (args.dryRun === true) {
        return buildDeletePreview({
          target,
          removed: { id: req.id, name: req.name, method: req.method, url: req.url },
          hashParts,
        });
      }
      if (args.confirm !== true) throw badRequest('"confirm" must be true to delete a request');
      if (typeof args.previewHash !== 'string' || !args.previewHash.trim()) {
        throw new McpToolError('NEEDS_APPROVAL', 'Preview hash is required to delete a request. Run delete_request with dryRun:true first and pass the returned previewHash.');
      }
      await assertPreviewFresh(args, previewHash, services, audit);
      await services.collection.deleteRequest(col.id, req.id);
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return { deleted: true, request: req.name };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.getRequestScript],
    handle({ args, services, collections }) {
      const col = resolveCollectionByLabel(args.collection, collections);
      const req = resolveRequestByLabel(args.request, col);
      const phase = args.phase as 'pre-request' | 'post-response';
      if (phase !== 'pre-request' && phase !== 'post-response') throw badRequest('"phase" must be "pre-request" or "post-response"');
      const script = services.collection.getRequestScript(col.id, req.id, phase);
      return { collection: col.name, request: req.name, phase, script: script ?? '' };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.setRequestScript],
    async handle({ args, services, collections }) {
      const col = resolveCollectionByLabel(args.collection, collections);
      const req = resolveRequestByLabel(args.request, col);
      const phase = args.phase as 'pre-request' | 'post-response';
      if (phase !== 'pre-request' && phase !== 'post-response') throw badRequest('"phase" must be "pre-request" or "post-response"');
      if (typeof args.script !== 'string') throw badRequest('"script" is required');
      const current = services.collection.getRequestScript(col.id, req.id, phase) ?? '';
      const validation = validationFromErrors(validateJavaScript(args.script, `script.${phase}`));
      const hashParts = ['set_request_script', col.id, req.id, phase, current, args.script];
      const target = { collection: col.name, request: req.name, phase };
      const audit = { tool: 'set_request_script', collectionId: col.id, requestId: req.id, target: `${req.name}:${phase}` };

      if (args.dryRun === true) {
        return buildPreview({
          target,
          before: current,
          after: args.script,
          hashParts,
          validation,
        });
      }
      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, audit, { additive: current.trim() === '' });
      await services.collection.setRequestScript(col.id, req.id, phase, args.script);
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return {
        updated: true,
        collection: col.name,
        request: req.name,
        phase,
        ...(validation.errors.length > 0 ? { validation } : {}),
      };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.reorderCollectionItems],
    async handle({ args, services, collections }) {
      const col = resolveCollectionByLabel(args.collection, collections);
      if (!Array.isArray(args.order)) throw badRequest('"order" must be an array');
      let parentId: string | undefined;
      if (typeof args.folder === 'string' && args.folder.trim()) {
        const fq = args.folder.toLowerCase();
        const folderMeta = enumerateFolders(col).find(
          (f) => f.folderPath === args.folder || f.folderPath.toLowerCase() === fq
        );
        if (!folderMeta) throw badRequest(`folder "${args.folder}" not found in collection "${col.name}"`);
        parentId = folderMeta.folderId;
      }
      // Resolve order items — accept names or ids
      const allItems = parentId
        ? (col.items.find((i) => i.id === parentId) as CollectionFolderItem)?.items ?? []
        : col.items;
      const resolvedIds = (args.order as string[]).map((nameOrId) => {
        const item = allItems.find((i) => i.id === nameOrId || i.name === nameOrId);
        return item?.id ?? nameOrId;
      });
      const audit = { tool: 'reorder_collection_items', collectionId: col.id, target: parentId ?? col.name };
      const beforeOrder = allItems.map((i) => ({ id: i.id, name: i.name }));
      const hashParts = ['reorder_collection_items', col.id, parentId, resolvedIds, beforeOrder];
      const orderedIds = [
        ...resolvedIds.filter((id) => allItems.some((i) => i.id === id)),
        ...allItems.filter((i) => !resolvedIds.includes(i.id)).map((i) => i.id),
      ];
      const afterOrder = orderedIds.map((id) => {
        const item = allItems.find((i) => i.id === id);
        return { id, name: item?.name };
      });
      if (args.dryRun === true) {
        return withMcpResultEnvelope(buildPreview({
          target: { collection: col.name, folder: args.folder ?? null },
          before: { order: beforeOrder },
          after: { order: afterOrder },
          hashParts,
        }), {
          summary: `Preview only: reorder_collection_items would change the order in "${col.name}". No changes were written.`,
          artifacts: [],
          warnings: [],
          truncated: false,
          nextActions: [],
        });
      }
      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, audit);
      await services.collection.reorderItems(col.id, parentId, resolvedIds);
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return { reordered: true, collection: col.name, order: args.order };
    },
  },
];
