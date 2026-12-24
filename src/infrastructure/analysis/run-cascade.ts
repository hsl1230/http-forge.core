/**
 * A-07 cross-request cascade grouping.
 *
 * Groups downstream failures under likely upstream root causes using suite
 * request order, variable writes in embedded request/script nodes, and
 * `{{variable}}` references in downstream requests. Original failures are
 * never removed: every group carries its member references and the caller keeps
 * the flat failure list. Ambiguous variable producers are left ungrouped.
 */

import type { RunDiagnosticResult, RunFailureClassification } from './run-diagnostics';
import type { TestSuite } from '../test-suite/interfaces';

export interface CascadeDependency {
  fromRequestId: string;
  toRequestId: string;
  variable: string;
  confidence: 'high' | 'medium';
  evidence: string[];
}

export interface CascadeGroupMember {
  requestId: string;
  requestName: string;
  iteration: number;
  category: string;
  confidence: string;
  reasonCode: string;
  evidenceIds: string[];
}

export interface RunCascadeGroup {
  id: string;
  rootRequestId: string;
  rootRequestName: string;
  rootCategory: string;
  rootReasonCode: string;
  confidence: 'high' | 'medium';
  dependencies: CascadeDependency[];
  members: CascadeGroupMember[];
  root: CascadeGroupMember;
  originalFailureCount: number;
  note: string;
}

interface RequestNodeInfo {
  requestId: string;
  name: string;
  order: number;
  produces: string[];
  references: string[];
}

const VARIABLE_WRITE_PATTERN = /pm\.(?:environment|collectionVariables|variables|globals)\.set\(\s*['"]([^'"]+)['"]/g;
const VARIABLE_REF_PATTERN = /\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g;

function extractVars(text: string, pattern: RegExp): string[] {
  const found = new Set<string>();
  let match: RegExpExecArray | null;
  const re = new RegExp(pattern.source, 'g');
  while ((match = re.exec(text)) !== null) found.add(match[1]);
  return [...found];
}

function scriptText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map((v) => (typeof v === 'string' ? v : '')).join('\n');
  return '';
}

function requestReferenceText(request: unknown, result?: RunDiagnosticResult): string {
  if (request && typeof request === 'object') {
    const r = request as Record<string, unknown>;
    const parts: unknown[] = [r.url, r.headers, r.query, r.body, r.auth];
    return parts.map((part) => {
      if (typeof part === 'string') return part;
      try { return JSON.stringify(part ?? ''); } catch { return ''; }
    }).join('\n');
  }
  if (result) {
    return [
      result.url,
      result.request?.url,
      result.request?.headers,
      result.request?.body,
      result.executedRequest?.url,
      result.executedRequest?.headers,
      result.executedRequest?.body,
    ].map((part) => {
      if (typeof part === 'string') return part;
      try { return JSON.stringify(part ?? ''); } catch { return ''; }
    }).join('\n');
  }
  return '';
}

/** Looks up a collection request (url, headers, body, auth, scripts) by id. */
export interface CascadeRequestSource {
  findRequest(collectionId: string, requestId: string): unknown;
}

function collectSuiteRequestNodes(suite: TestSuite | undefined, collections?: CascadeRequestSource): RequestNodeInfo[] {
  if (!suite) return [];
  const out: RequestNodeInfo[] = [];
  let order = 0;
  // Suites loaded from disk carry only request references; `embeddedRequest`
  // is filled in at run time. Resolve the request from its collection so the
  // grouping sees the same scripts and `{{variable}}` references the run used.
  const resolveRequest = (request: Record<string, unknown>): Record<string, unknown> => {
    if (request.embeddedRequest && typeof request.embeddedRequest === 'object') {
      return request.embeddedRequest as Record<string, unknown>;
    }
    if (!collections || typeof request.collectionId !== 'string' || typeof request.requestId !== 'string') return {};
    try {
      const found = collections.findRequest(request.collectionId, request.requestId);
      return found && typeof found === 'object' ? found as Record<string, unknown> : {};
    } catch {
      return {};
    }
  };
  const walk = (nodes: unknown[] | undefined, pendingScripts: string[] = []) => {
    for (const raw of nodes ?? []) {
      if (!raw || typeof raw !== 'object') continue;
      const node = raw as Record<string, unknown>;
      if (node.type === 'request') {
        const request = (node.request ?? {}) as Record<string, unknown>;
        const embedded = resolveRequest(request);
        const scripts = (embedded.scripts ?? {}) as Record<string, unknown>;
        const scriptWrites = [
          ...pendingScripts,
          scriptText(scripts.preRequest),
          scriptText(scripts.postResponse),
        ].flatMap((text) => extractVars(text, VARIABLE_WRITE_PATTERN));
        out.push({
          requestId: String(request.requestId ?? embedded.id ?? ''),
          name: String(request.name ?? embedded.name ?? request.requestId ?? ''),
          order: order++,
          produces: [...new Set(scriptWrites)],
          references: extractVars(requestReferenceText({ ...embedded, name: request.name }), VARIABLE_REF_PATTERN),
        });
        pendingScripts = [];
        continue;
      }
      if (node.type === 'script') {
        const text = [node.script, node.scriptRef].map(scriptText).join('\n');
        pendingScripts.push(...extractVars(text, VARIABLE_WRITE_PATTERN));
        continue;
      }
      for (const key of ['nodes', 'then', 'else', 'default']) {
        if (Array.isArray(node[key])) walk(node[key] as unknown[], pendingScripts);
      }
      if (Array.isArray(node.elseif)) {
        for (const branch of node.elseif as unknown[]) {
          if (branch && typeof branch === 'object') walk((branch as Record<string, unknown>).nodes as unknown[], pendingScripts);
        }
      }
      if (Array.isArray(node.cases)) {
        for (const branch of node.cases as unknown[]) {
          if (branch && typeof branch === 'object') walk((branch as Record<string, unknown>).nodes as unknown[], pendingScripts);
        }
      }
    }
  };
  walk(suite.nodes as unknown[] | undefined);
  return out;
}

/**
 * Build cascade groups for a set of diagnosed failures. `suite` is optional;
 * without suite scripts/order no edges are inferred and no groups are returned.
 * Pass `collections` for suites loaded from disk, whose request nodes do not
 * carry the request's scripts and URL.
 */
export function buildRunCascadeGroups(input: {
  results: RunDiagnosticResult[];
  classifications: RunFailureClassification[];
  suite?: TestSuite;
  collections?: CascadeRequestSource;
  evidenceIdByFailure?: Map<string, string[]>;
}): RunCascadeGroup[] {
  const nodes = collectSuiteRequestNodes(input.suite, input.collections);
  if (nodes.length === 0 || input.classifications.length < 2) return [];
  const orderByRequestId = new Map<string, number>();
  const producesByRequest = new Map<string, string[]>();
  const referencesByRequest = new Map<string, Set<string>>();
  for (const node of nodes) {
    if (!node.requestId) continue;
    orderByRequestId.set(node.requestId, node.order);
    producesByRequest.set(node.requestId, node.produces);
    referencesByRequest.set(node.requestId, new Set(node.references));
  }

  // The run result order is the authoritative execution order for this run.
  const resultOrder = new Map<string, number>();
  input.results.forEach((result, index) => {
    if (!resultOrder.has(result.requestId)) resultOrder.set(result.requestId, index);
  });
  const failedIds = new Set(input.classifications.map((c) => c.requestId));
  const dependencies: CascadeDependency[] = [];
  for (const consumer of input.classifications) {
    const refs = referencesByRequest.get(consumer.requestId);
    if (!refs || refs.size === 0) continue;
    const consumerOrder = resultOrder.get(consumer.requestId) ?? orderByRequestId.get(consumer.requestId) ?? 0;
    for (const variable of refs) {
      const producers = input.results.filter((result) => {
        if (result.requestId === consumer.requestId) return false;
        if (!failedIds.has(result.requestId)) return false;
        const order = resultOrder.get(result.requestId) ?? orderByRequestId.get(result.requestId) ?? 0;
        return order < consumerOrder && (producesByRequest.get(result.requestId) ?? []).includes(variable);
      });
      // Ambiguous producers are intentionally left ungrouped.
      if (producers.length !== 1) continue;
      const producer = producers[0];
      dependencies.push({
        fromRequestId: producer.requestId,
        toRequestId: consumer.requestId,
        variable,
        confidence: orderByRequestId.has(producer.requestId) && orderByRequestId.has(consumer.requestId) ? 'high' : 'medium',
        evidence: [
          `variable:{{${variable}}}`,
          `producer:${producer.requestId}`,
          `consumer:${consumer.requestId}`,
          `order:${resultOrder.get(producer.requestId) ?? '?'}->${consumerOrder}`,
        ],
      });
    }
  }
  if (dependencies.length === 0) return [];

  const outgoing = new Map<string, CascadeDependency[]>();
  const incoming = new Map<string, CascadeDependency[]>();
  for (const dep of dependencies) {
    outgoing.set(dep.fromRequestId, [...(outgoing.get(dep.fromRequestId) ?? []), dep]);
    incoming.set(dep.toRequestId, [...(incoming.get(dep.toRequestId) ?? []), dep]);
  }
  const classificationById = new Map<string, RunFailureClassification>();
  for (const classification of input.classifications) classificationById.set(classification.requestId, classification);
  const memberOf = (classification: RunFailureClassification): CascadeGroupMember => ({
    requestId: classification.requestId,
    requestName: classification.requestName,
    iteration: classification.iteration,
    category: classification.category,
    confidence: classification.confidence,
    reasonCode: classification.reasonCode,
    evidenceIds: input.evidenceIdByFailure?.get(`${classification.requestId}\u0000${classification.iteration}`) ?? [],
  });

  const groups: RunCascadeGroup[] = [];
  const assigned = new Set<string>();
  const roots = input.classifications.filter((c) => !(incoming.get(c.requestId)?.length) && (outgoing.get(c.requestId)?.length));
  for (const root of roots) {
    const visited = new Set<string>([root.requestId]);
    const queue = [root.requestId];
    const groupDeps: CascadeDependency[] = [];
    while (queue.length > 0) {
      const current = queue.shift()!;
      for (const dep of outgoing.get(current) ?? []) {
        if (!groupDeps.includes(dep)) groupDeps.push(dep);
        if (!visited.has(dep.toRequestId)) {
          visited.add(dep.toRequestId);
          queue.push(dep.toRequestId);
        }
      }
    }
    const members = [...visited]
      .map((id) => classificationById.get(id))
      .filter((c): c is RunFailureClassification => Boolean(c));
    if (members.length < 2) continue;
    const downstream = members.filter((m) => m.requestId !== root.requestId && !assigned.has(m.requestId));
    if (downstream.length === 0) continue;
    downstream.forEach((m) => assigned.add(m.requestId));
    groups.push({
      id: `cascade-${root.requestId}`,
      rootRequestId: root.requestId,
      rootRequestName: root.requestName,
      rootCategory: root.category,
      rootReasonCode: root.reasonCode,
      confidence: groupDeps.every((d) => d.confidence === 'high') ? 'high' : 'medium',
      dependencies: groupDeps,
      root: memberOf(root),
      members: downstream.map(memberOf),
      originalFailureCount: members.length,
      note: 'Grouped by likely dependency; original failures remain listed separately.',
    });
  }
  return groups;
}
