/**
 * Collection-version drift guard for suite runs.
 *
 * Compares the version pinned in a suite's `collectionVersions` map with the
 * current collection version and warns when they diverge. Kept separate from
 * the executor so the flow runner only orchestrates.
 */
import type { ICollectionLookup } from '../types/collection';

function collectCollectionIds(nodes: any[]): Set<string> {
  const ids = new Set<string>();
  const walk = (list: any[]) => {
    for (const n of list || []) {
      if (!n || typeof n !== 'object') continue;
      if (n.type === 'request' && n.request?.collectionId) ids.add(String(n.request.collectionId));
      if (Array.isArray(n.nodes)) walk(n.nodes);
      if (Array.isArray(n.then)) walk(n.then);
      if (Array.isArray(n.else)) walk(n.else);
      if (Array.isArray(n.elseif)) n.elseif.forEach((b: any) => Array.isArray(b?.nodes) && walk(b.nodes));
      if (Array.isArray(n.cases)) n.cases.forEach((c: any) => Array.isArray(c?.nodes) && walk(c.nodes));
      if (Array.isArray(n.default) && typeof n.default !== 'string') walk(n.default);
      if (Array.isArray(n.defaultNodes)) walk(n.defaultNodes);
    }
  };
  walk(Array.isArray(nodes) ? nodes : []);
  return ids;
}

export function warnOnCollectionVersionDrift(
  suite: any,
  lookup: ICollectionLookup,
  warn: (message: string) => void = console.warn
): void {
  try {
    const pinned = suite?.collectionVersions && typeof suite.collectionVersions === 'object'
      ? suite.collectionVersions as Record<string, string>
      : {};
    for (const cid of collectCollectionIds(Array.isArray(suite?.nodes) ? suite.nodes : [])) {
      const col = lookup.getCollection(cid);
      if (col && pinned[cid] && (col as any).version && String((col as any).version) !== String(pinned[cid])) {
        warn(
          `[http-forge] Suite "${suite.name}" pinned collection "${cid}" v${pinned[cid]} but current is v${(col as any).version} — suite may be stale.`
        );
      }
    }
  } catch {
    // Non-fatal: drift warnings must never block a run.
  }
}
