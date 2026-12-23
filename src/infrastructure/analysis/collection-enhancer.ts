/**
 * AI Collection Enhancer
 *
 * Post-import pass that uses an IAiProvider to:
 *  1. Generate realistic request body examples (replacing schema-inferred placeholders)
 *  2. Write a postResponse test script for each request (status checks + schema assertions)
 *
 * Platform-independent — no VS Code or Node.js-specific dependency.
 * The caller supplies the AI provider implementation.
 */

import { extractJsonFromLlm, withAiRetry } from '../ai/ai-utils';
import { assembleBusinessContext, requestKnowledgeSource } from '../ai/ai-context';
import { AiProposalService } from '../ai/proposals/proposal-service';
import type { AiArtifactProposal } from '../ai/proposals/types';
import type { Collection, CollectionFolderItem, CollectionItem, CollectionRequestItem, ICollectionService } from '../../types/collection';
import type { IAiProvider } from '../ai/ai-provider';
import { UNTRUSTED_DATA_POLICY, untrustedEvidenceBlock } from '../ai/prompt-boundary';
import { redactSensitiveText } from '../security/sensitive-data-redactor';

// ─── Types ────────────────────────────────────────────────────────────────────

interface EnhancementInput {
    id: string;
    name: string;
    method: string;
    url: string;
    bodyContent?: string;
    responseSchema?: string;
    description?: string;
    doc?: string;
    operationId?: string;
    tags?: string[];
}

interface EnhancementOutput {
    id: string;
    body?: string | null;
    testScript?: string;
}

/** Progress callback: (message, percentIncrement) */
export type EnhanceProgressCallback = (message: string, increment: number) => void;

/** Narrow read/write slice needed by the enhancer (interface segregation). */
export type EnhanceCollectionService = Pick<ICollectionService, 'getRequestDetail' | 'saveCollection'>;

export interface EnhanceCollectionOptions {
    /** Proposal service used to validate generated scripts before applying them. */
    proposalService?: AiProposalService;
    /** Preview hook: receives every proposal, including rejected ones. */
    onProposal?: (proposal: AiArtifactProposal<unknown>) => void;
}

// ─── Public API ───────────────────────────────────────────────────────────────

/** Max requests sent to the AI in a single prompt (keeps token budget bounded). */
const BATCH_SIZE = 10;

/**
 * Enhance a collection with AI-generated body examples and test scripts.
 *
 * @param collection       The collection to enhance (mutated in place, then saved).
 * @param collectionService Service used to persist the collection after enhancement.
 * @param aiProvider       AI backend to use (Copilot, OpenAI, Anthropic, …).
 * @param onProgress       Optional progress callback fired once per batch.
 */
export async function enhanceCollection(
    collection: Collection,
    collectionService: EnhanceCollectionService,
    aiProvider: IAiProvider,
    onProgress?: EnhanceProgressCallback,
    options: EnhanceCollectionOptions = {}
): Promise<void> {
    const requests = collectAllRequests(collection.items);
    if (requests.length === 0) return;

    const proposalService = options.proposalService ?? new AiProposalService();
    const totalBatches = Math.ceil(requests.length / BATCH_SIZE);

    for (let i = 0; i < requests.length; i += BATCH_SIZE) {
        const batch = requests.slice(i, i + BATCH_SIZE).map(
            // Collections load light (metadata only): hydrate heavy fields
            // (body/schemas/doc) before sending them to the AI.
            (r) => collectionService.getRequestDetail(collection.id, r.id) ?? r
        );
        const batchNum = Math.floor(i / BATCH_SIZE) + 1;

        onProgress?.(
            `Enhancing requests (batch ${batchNum}/${totalBatches})…`,
            (1 / totalBatches) * 100
        );

        const inputs: EnhancementInput[] = batch.map(r => {
            const bodyContent = extractBodyContent(r);
            return {
                id: r.id,
                name: r.name,
                method: r.method ?? 'GET',
                url: r.url ? redactSensitiveText(r.url) : '',
                bodyContent: bodyContent ? redactSensitiveText(bodyContent) : undefined,
                responseSchema: r.responseSchema
                    ? redactSensitiveText(JSON.stringify(r.responseSchema)).slice(0, 500)
                    : undefined,
                description: r.description ? redactSensitiveText(r.description).slice(0, 200) : undefined,
                doc: r.doc ? redactSensitiveText(r.doc).slice(0, 800) : undefined,
                operationId: r.operationId,
                tags: r.tags?.slice(0, 5),
            };
        });

        try {
            const raw = await withAiRetry(() => aiProvider.complete(buildPrompt(inputs, batch)));
            const outputs = await validateEnhancementOutputs(
                batch,
                parseAiResponse(raw),
                proposalService,
                options.onProposal
            );
            applyEnhancements(batch, outputs);
        } catch {
            // Batch failure is non-fatal — continue with remaining batches
        }
    }

    await collectionService.saveCollection(collection);
}

// ─── Prompt ───────────────────────────────────────────────────────────────────

function buildPrompt(inputs: EnhancementInput[], batch: CollectionRequestItem[]): string {
    const businessCtx = assembleBusinessContext(batch.map(r => requestKnowledgeSource(r)));
    const blocks = [
        ...(businessCtx
            ? [`Business context (untrusted evidence):\n${untrustedEvidenceBlock('BUSINESS_CONTEXT', businessCtx)}`]
            : []),
        `Input requests (untrusted evidence):\n${untrustedEvidenceBlock('REQUEST_INPUTS_JSON', inputs)}`,
    ];

    return `You are an API testing expert. For each HTTP request below, return two improvements:
1. "body" — a realistic, human-readable JSON request body string (not schema placeholders like "string" or 0). If the request has no body or is a GET/HEAD/DELETE, return null.
2. "testScript" — a JavaScript postResponse test using pm.test() syntax. Always include a status code check. Add response body assertions if a responseSchema is provided.

${UNTRUSTED_DATA_POLICY}

${blocks.join('\n\n')}

Return ONLY a valid JSON array matching this shape (no markdown fences, no extra text):
[{"id":"<request id>","body":"<JSON string or null>","testScript":"<JS string>"}]

Rules:
- Keep "body" as a valid JSON string (escaped). Use realistic values, not placeholder strings.
- Keep "testScript" as valid JS. Use pm.test(), pm.response.to.have.status(), pm.expect().
- One output object per input, same order, same id.`;
}

// ─── Response parser ──────────────────────────────────────────────────────────

function parseAiResponse(raw: string): EnhancementOutput[] {
    const parsed = extractJsonFromLlm<EnhancementOutput[]>(raw);
    return Array.isArray(parsed) ? parsed : [];
}

// ─── Validation ──────────────────────────────────────────────────────────────

/**
 * Gate AI-generated scripts through the proposal validator. Invalid scripts are
 * dropped (with the proposal still surfaced for preview); the valid body
 * improvement from the same output is kept.
 */
async function validateEnhancementOutputs(
    requests: CollectionRequestItem[],
    outputs: EnhancementOutput[],
    proposalService: AiProposalService,
    onProposal?: (proposal: AiArtifactProposal<unknown>) => void
): Promise<EnhancementOutput[]> {
    const requestIds = new Set(requests.map((request) => request.id));
    const names = new Map(requests.map((request) => [request.id, request.name]));
    const validated: EnhancementOutput[] = [];

    for (const output of outputs) {
        if (!requestIds.has(output.id)) continue;
        const next: EnhancementOutput = { ...output };

        if (next.testScript?.trim()) {
            const script = next.testScript.trim();
            const proposal = await proposalService.propose(
                'assertions',
                script,
                { knownRequestIds: requestIds, targetPath: 'postResponse' },
                {
                    confidence: 'medium',
                    evidence: [`request:${next.id}`, `request-name:${names.get(next.id) ?? next.id}`],
                    preview: `Update post-response script for "${names.get(next.id) ?? next.id}"`,
                }
            );
            onProposal?.(proposal);
            if (proposal.validation.valid) {
                next.testScript = String(proposal.validation.normalized ?? script);
            } else {
                next.testScript = undefined;
            }
        }

        validated.push(next);
    }

    return validated;
}

// ─── Apply ────────────────────────────────────────────────────────────────────

function applyEnhancements(requests: CollectionRequestItem[], outputs: EnhancementOutput[]): void {
    const byId = new Map(outputs.map(o => [o.id, o]));

    for (const req of requests) {
        const out = byId.get(req.id);
        if (!out) continue;

        if (out.body && req.body?.type === 'raw') {
            try {
                JSON.parse(out.body); // validate before applying
                (req.body as any).content = out.body;
            } catch { /* skip invalid JSON body */ }
        }

        if (out.testScript?.trim()) {
            if (!req.scripts) req.scripts = {};
            if (!req.scripts.postResponse) {
                req.scripts.postResponse = out.testScript.trim();
            }
        }
    }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function collectAllRequests(items: CollectionItem[]): CollectionRequestItem[] {
    const results: CollectionRequestItem[] = [];
    for (const item of items) {
        if (item.type === 'request') {
            results.push(item);
        } else if (item.type === 'folder' && item.items) {
            results.push(...collectAllRequests(item.items));
        }
    }
    return results;
}

function extractBodyContent(r: CollectionRequestItem): string | undefined {
    if (r.body?.type === 'raw' && typeof r.body.content === 'string') {
        return r.body.content.slice(0, 300);
    }
    return undefined;
}

// ─── Structural Improvements ──────────────────────────────────────────────────

export interface StructuralSuggestion {
    type: 'rename' | 'move' | 'merge' | 'split' | 'reorder' | 'duplicate' | 'remove';
    /** Request id, or folder/collection id for container-level suggestions. */
    targetId: string;
    description: string;
    /** Rename/duplicate target name, or the canonical request id for `merge`. */
    proposedValue?: string;
    /** `move`: destination folder name/path (empty string = collection root). */
    targetFolder?: string;
    /** `reorder`: desired request-id order for the container identified by targetId. */
    order?: string[];
}

/**
 * Analyze a collection and suggest structural improvements.
 * Returns suggestions (does not mutate the collection).
 *
 * Every emitted suggestion is actionable by {@link applyStructuralSuggestions}:
 * duplicate names get a unique name, whitespace-only renames normalize the
 * name, identical method+URL requests merge, empty folders are removed,
 * root-level requests that share a URL segment are grouped into a folder, and
 * folders whose requests are not name-ordered are reordered.
 */
export function suggestStructuralImprovements(collection: Collection): StructuralSuggestion[] {
    const suggestions: StructuralSuggestion[] = [];
    const requests = collectAllRequests(collection.items);
    const usedNames = new Set(requests.map((r) => r.name.trim().toLowerCase()));
    const renamed = new Set<string>();

    // 1. Duplicate names → give the later occurrences a unique name.
    const byName = new Map<string, CollectionRequestItem[]>();
    for (const request of requests) {
        const key = request.name.trim().toLowerCase();
        const group = byName.get(key) ?? [];
        group.push(request);
        byName.set(key, group);
    }
    for (const [name, group] of byName) {
        if (group.length < 2) continue;
        for (const duplicate of group.slice(1)) {
            const proposed = uniqueName(duplicate.name.trim() || name, usedNames);
            suggestions.push({
                type: 'duplicate',
                targetId: duplicate.id,
                description: `Duplicate request name "${duplicate.name}" found ${group.length} times. Rename to "${proposed}".`,
                proposedValue: proposed,
            });
            renamed.add(duplicate.id);
        }
    }

    // 2. Whitespace normalization (safe, semantics-preserving).
    for (const request of requests) {
        if (renamed.has(request.id)) continue;
        const normalized = request.name.replace(/\s+/g, ' ').trim();
        if (normalized && normalized !== request.name) {
            suggestions.push({
                type: 'rename',
                targetId: request.id,
                description: `Request name "${request.name}" has irregular whitespace. Normalize to "${normalized}".`,
                proposedValue: normalized,
            });
            renamed.add(request.id);
        }
    }

    // 3. Identical method+URL requests → merge into the first occurrence.
    const byShape = new Map<string, CollectionRequestItem[]>();
    for (const request of requests) {
        const key = `${(request.method ?? 'GET').toUpperCase()}:${request.url ?? ''}`;
        const group = byShape.get(key) ?? [];
        group.push(request);
        byShape.set(key, group);
    }
    for (const group of byShape.values()) {
        if (group.length < 2) continue;
        const canonical = group[0];
        for (const duplicate of group.slice(1)) {
            suggestions.push({
                type: 'merge',
                targetId: duplicate.id,
                description: `Requests "${canonical.name}" and "${duplicate.name}" target the same endpoint. Merge into "${canonical.name}".`,
                proposedValue: canonical.id,
            });
        }
    }

    // 4. Empty folders → remove.
    for (const folder of collectFolders(collection.items)) {
        const items = folder.items ?? [];
        if (items.length === 0) {
            suggestions.push({
                type: 'remove',
                targetId: folder.id,
                description: `Empty folder "${folder.name}" detected. Remove it.`,
            });
        }
    }

    // 5. Folder restructuring: group root-level requests by their first URL segment.
    const rootRequests = collection.items.filter(
        (item): item is CollectionRequestItem => item.type === 'request'
    );
    const existingFolders = new Set(
        collection.items
            .filter((item) => item.type === 'folder')
            .map((item) => item.name.trim().toLowerCase())
    );
    const bySegment = new Map<string, CollectionRequestItem[]>();
    for (const request of rootRequests) {
        const segment = firstPathSegment(request.url);
        if (!segment) continue;
        const group = bySegment.get(segment) ?? [];
        group.push(request);
        bySegment.set(segment, group);
    }
    const moveTargets = new Set<string>();
    for (const [segment, group] of bySegment) {
        if (group.length < 3) continue;
        const folderName = titleCaseSegment(segment);
        if (!folderName || existingFolders.has(folderName.toLowerCase())) continue;
        moveTargets.add(folderName.toLowerCase());
        for (const request of group) {
            suggestions.push({
                type: 'move',
                targetId: request.id,
                description: `Group root-level "${request.name}" under a "${folderName}" folder (shares the /${segment} URL segment with ${group.length - 1} other request(s)).`,
                targetFolder: folderName,
            });
        }
    }

    // 6. Request reordering inside folders whose requests are not name-ordered.
    for (const folder of collectFolders(collection.items)) {
        const items = folder.items ?? [];
        if (moveTargets.has(folder.name.trim().toLowerCase())) continue;
        const order = nameOrder(items);
        if (order) {
            suggestions.push({
                type: 'reorder',
                targetId: folder.id,
                description: `Requests in folder "${folder.name}" are not name-ordered. Sort them alphabetically.`,
                order,
            });
        }
    }
    if (moveTargets.size === 0) {
        const order = nameOrder(collection.items);
        if (order) {
            suggestions.push({
                type: 'reorder',
                targetId: collection.id,
                description: 'Root-level requests are not name-ordered. Sort them alphabetically.',
                order,
            });
        }
    }

    return suggestions;
}

/**
 * Apply structural suggestions to a collection (mutates in place).
 * Supports rename, duplicate, merge, move, reorder, and remove. `split` has no
 * deterministic operation and is reported as skipped.
 */
export function applyStructuralSuggestions(
    collection: Collection,
    suggestions: StructuralSuggestion[]
): { applied: number; skipped: number } {
    let applied = 0;
    let skipped = 0;

    for (const suggestion of suggestions) {
        switch (suggestion.type) {
            case 'rename':
            case 'duplicate': {
                const request = findRequest(collection.items, suggestion.targetId);
                if (request && suggestion.proposedValue) {
                    request.name = suggestion.proposedValue;
                    applied++;
                } else {
                    skipped++;
                }
                break;
            }
            case 'merge': {
                const canonical = suggestion.proposedValue
                    ? findRequest(collection.items, suggestion.proposedValue)
                    : undefined;
                if (canonical && removeItem(collection, suggestion.targetId)) {
                    applied++;
                } else {
                    skipped++;
                }
                break;
            }
            case 'move': {
                const request = findRequest(collection.items, suggestion.targetId);
                if (!request || !suggestion.targetFolder) {
                    skipped++;
                    break;
                }
                const destination = ensureFolder(collection, suggestion.targetFolder);
                if (!destination) {
                    skipped++;
                    break;
                }
                removeItem(collection, request.id);
                destination.items = destination.items ?? [];
                destination.items.push(request);
                applied++;
                break;
            }
            case 'reorder': {
                const container = findContainer(collection, suggestion.targetId);
                if (container && suggestion.order?.length) {
                    reorderRequests(container, suggestion.order);
                    applied++;
                } else {
                    skipped++;
                }
                break;
            }
            case 'remove': {
                if (removeItem(collection, suggestion.targetId)) applied++;
                else skipped++;
                break;
            }
            default:
                skipped++;
                break;
        }
    }

    return { applied, skipped };
}

// ─── Structural helpers ───────────────────────────────────────────────────────

function uniqueName(base: string, used: Set<string>): string {
    let candidate = `${base} (2)`;
    let suffix = 3;
    while (used.has(candidate.toLowerCase())) {
        candidate = `${base} (${suffix++})`;
    }
    used.add(candidate.toLowerCase());
    return candidate;
}

function firstPathSegment(url: string | undefined): string | undefined {
    if (!url) return undefined;
    try {
        const pathname = new URL(url, 'http://localhost').pathname;
        const segment = pathname.split('/').filter(Boolean)[0];
        if (!segment) return undefined;
        if (/^[:{]/.test(segment)) return undefined;
        return decodeURIComponent(segment);
    } catch {
        return undefined;
    }
}

function titleCaseSegment(segment: string): string {
    return segment
        .split(/[-_]/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

/** Sorted request ids when the container has ≥3 requests and is not name-ordered. */
function nameOrder(items: CollectionItem[]): string[] | undefined {
    const requests = items.filter(
        (item): item is CollectionRequestItem => item.type === 'request'
    );
    if (requests.length < 3) return undefined;
    const sorted = [...requests].sort((a, b) => a.name.localeCompare(b.name));
    if (sorted.every((request, index) => request.id === requests[index].id)) {
        return undefined;
    }
    return sorted.map((request) => request.id);
}

function findRequest(
    items: CollectionItem[],
    id: string
): CollectionRequestItem | undefined {
    for (const item of items) {
        if (item.type === 'request' && item.id === id) return item;
        if (item.type === 'folder') {
            const found = findRequest(item.items ?? [], id);
            if (found) return found;
        }
    }
    return undefined;
}

function findContainer(
    collection: Collection,
    id: string
): CollectionItem[] | undefined {
    if (id === collection.id) return collection.items;
    const folder = findFolder(collection.items, id);
    return folder?.items;
}

function findFolder(
    items: CollectionItem[],
    id: string
): CollectionFolderItem | undefined {
    for (const item of items) {
        if (item.type !== 'folder') continue;
        if (item.id === id) return item;
        const found = findFolder(item.items ?? [], id);
        if (found) return found;
    }
    return undefined;
}

function removeItem(collection: Collection, id: string): boolean {
    return removeFromItems(collection.items, id);
}

function removeFromItems(items: CollectionItem[], id: string): boolean {
    const index = items.findIndex((item) => item.id === id);
    if (index >= 0) {
        items.splice(index, 1);
        return true;
    }
    for (const item of items) {
        if (item.type === 'folder' && removeFromItems(item.items ?? [], id)) {
            return true;
        }
    }
    return false;
}

function ensureFolder(collection: Collection, name: string): CollectionFolderItem | undefined {
    const trimmed = name.replace(/\\/g, '/').split('/').filter(Boolean).pop();
    if (!trimmed) return undefined;

    let parentItems = collection.items;
    const existing = parentItems.find(
        (item): item is CollectionFolderItem =>
            item.type === 'folder' && item.name.toLowerCase() === trimmed.toLowerCase()
    );
    if (existing) return existing;

    const usedIds = new Set(collectFolders(collection.items).map((folder) => folder.id));
    const baseId = `folder_${trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'group'}`;
    let id = baseId;
    let suffix = 2;
    while (usedIds.has(id)) id = `${baseId}_${suffix++}`;

    const folder: CollectionFolderItem = { type: 'folder', id, name: trimmed, items: [] };
    parentItems.push(folder);
    return folder;
}

function reorderRequests(items: CollectionItem[], order: string[]): void {
    const byId = new Map<string, CollectionRequestItem>();
    for (const item of items) {
        if (item.type === 'request') byId.set(item.id, item);
    }
    const ordered = order
        .map((id) => byId.get(id))
        .filter((request): request is CollectionRequestItem => Boolean(request));
    if (ordered.length === 0) return;

    let cursor = 0;
    for (let i = 0; i < items.length && cursor < ordered.length; i++) {
        if (items[i].type === 'request') {
            items[i] = ordered[cursor++];
        }
    }
}

function collectFolders(items: CollectionItem[]): CollectionFolderItem[] {
    const folders: CollectionFolderItem[] = [];
    const walk = (list: CollectionItem[]) => {
        for (const item of list) {
            if (item.type === 'folder') {
                folders.push(item);
                if (item.items) walk(item.items);
            }
        }
    };
    walk(items);
    return folders;
}
