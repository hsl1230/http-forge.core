/**
 * Pure node-shape helpers for the suite flow engine.
 * No execution state — safe to unit test and reuse.
 */
import type { SuiteRequest } from '../infrastructure/test-suite/interfaces';

export function toFlatRequestRef(node: any): SuiteRequest | undefined {
  const request = node?.type === 'request' && node?.request ? node.request : node;
  if (!request || typeof request !== 'object') return undefined;
  if (!request.collectionId || !request.requestId || !request.name) return undefined;
  const embeddedRequest = (node?.type === 'request' ? node.embeddedRequest : undefined)
    ?? request.embeddedRequest;
  return {
    slug: request.slug,
    collectionId: request.collectionId,
    collectionName: request.collectionName ?? '',
    requestId: request.requestId,
    name: request.name,
    method: request.method ?? 'GET',
    folderPath: request.folderPath ?? '',
    enabled: request.enabled,
    ...(embeddedRequest ? { embeddedRequest } : {}),
  };
}

/** Name matched by `pm.setNextRequest`. Mirrors the flat-suite first-match rule. */
export function requestNodeName(node: any): string | undefined {
  if (!node || typeof node !== 'object' || node.type !== 'request') return undefined;
  return node.request?.name || node.name;
}

export function isRequestNode(node: any): boolean {
  if (!node || typeof node !== 'object') return false;
  if (node.type === 'request') return !!toFlatRequestRef(node);
  return !!(node.collectionId && node.requestId && node.name);
}

export function resolveChildren(node: any, keys: string[]): any[] {
  for (const key of keys) {
    const value = node?.[key];
    if (Array.isArray(value)) return value;
  }
  return [];
}

export function countEligibleRequests(nodes: any[], filter?: string[]): number {
  let count = 0;
  const stack = [...nodes];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || node.enabled === false) continue;
    if (isRequestNode(node)) {
      const req = toFlatRequestRef(node);
      if (req && (!filter || filter.some(f => req.name.toLowerCase().includes(f.toLowerCase())))) count += 1;
      continue;
    }
    for (const key of ['nodes', 'then', 'body', 'else', 'elseNodes', 'default', 'defaultNodes']) {
      if (Array.isArray(node[key])) stack.push(...node[key]);
    }
    if (Array.isArray(node.elseif)) {
      for (const branch of node.elseif) {
        if (Array.isArray(branch?.nodes)) stack.push(...branch.nodes);
        if (Array.isArray(branch?.then)) stack.push(...branch.then);
      }
    }
    if (Array.isArray(node.cases)) {
      for (const caseNode of node.cases) {
        if (Array.isArray(caseNode?.nodes)) stack.push(...caseNode.nodes);
        if (Array.isArray(caseNode?.then)) stack.push(...caseNode.then);
      }
    }
  }
  return count;
}

export function estimateEnabledRequestNodes(
  nodes: any[],
  resolveSuiteNodes?: (node: any) => any[] | undefined
): number {
  let count = 0;
  for (const node of nodes || []) {
    if (!node || typeof node !== 'object' || node.enabled === false) continue;
    if (isRequestNode(node)) {
      count += 1;
      continue;
    }
    const type = typeof node.type === 'string' ? node.type.toLowerCase() : '';
    if (type === 'suite') {
      const referenced = resolveSuiteNodes?.(node);
      count += estimateEnabledRequestNodes(referenced ?? [], resolveSuiteNodes);
      continue;
    }
    if (type === 'if') {
      const branchCounts: number[] = [estimateEnabledRequestNodes(resolveChildren(node, ['then', 'nodes', 'body']), resolveSuiteNodes)];
      if (Array.isArray(node.elseif)) {
        for (const branch of node.elseif) {
          branchCounts.push(estimateEnabledRequestNodes(resolveChildren(branch, ['then', 'nodes', 'body']), resolveSuiteNodes));
        }
      }
      branchCounts.push(estimateEnabledRequestNodes(resolveChildren(node, ['else', 'elseNodes']), resolveSuiteNodes));
      count += Math.max(...branchCounts, 0);
      continue;
    }
    if (type === 'switch') {
      const branchCounts: number[] = [];
      if (Array.isArray(node.cases)) {
        for (const caseNode of node.cases) {
          branchCounts.push(estimateEnabledRequestNodes(resolveChildren(caseNode, ['then', 'nodes', 'body']), resolveSuiteNodes));
        }
      }
      branchCounts.push(estimateEnabledRequestNodes(resolveChildren(node, ['default', 'defaultNodes']), resolveSuiteNodes));
      count += Math.max(...branchCounts, 0);
      continue;
    }
    if (type === 'while' || type === 'for') {
      const perLoop = estimateEnabledRequestNodes(resolveChildren(node, ['then', 'nodes', 'body']), resolveSuiteNodes);
      const configured = Number(node.maxIterations);
      const loopIterations = Number.isFinite(configured) && configured > 0
        ? Math.max(1, Math.min(10_000, Math.floor(configured)))
        : 1;
      count += perLoop * loopIterations;
      continue;
    }
    count += estimateEnabledRequestNodes(resolveChildren(node, ['then', 'nodes', 'body']), resolveSuiteNodes);
  }
  return count;
}
