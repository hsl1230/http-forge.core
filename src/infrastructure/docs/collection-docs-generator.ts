/**
 * Static collection documentation generator.
 *
 * Produces a self-contained HTML bundle from a collection so non-technical
 * stakeholders can browse the API without VS Code, a server, or a database.
 * The generator is pure: callers decide where to write the files.
 */

import type {
  Collection,
  CollectionFolderItem,
  CollectionRequestItem,
} from '../../types/collection';
import { generateSlug } from '../collection/folder-io';

export interface CollectionDocsOptions {
  /** Page title. Defaults to the collection name. */
  title?: string;
  /** Optional timestamp shown in the footer; omitted by default for determinism. */
  generatedAt?: string;
}

export interface DocsFile {
  path: string;
  content: string;
}

export interface DocsBundle {
  files: DocsFile[];
}

interface FlatRequest {
  request: CollectionRequestItem;
  folderPath: string[];
  slug: string;
}

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function slug(value: string): string {
  return generateSlug(value || 'item');
}

function flattenRequests(
  items: Collection['items'],
  folderPath: string[],
  out: FlatRequest[],
  requestSlugs: Set<string>,
): void {
  for (const item of items) {
    if (item.type === 'folder') {
      const folder = item as CollectionFolderItem;
      flattenRequests(folder.items ?? [], [...folderPath, folder.name], out, requestSlugs);
      continue;
    }
    const request = item as CollectionRequestItem;
    const base = slug(request.name || `${request.method}-${request.url}`) || 'request';
    let candidate = base;
    let n = 2;
    while (requestSlugs.has(candidate)) {
      candidate = `${base}-${n++}`;
    }
    requestSlugs.add(candidate);
    out.push({ request, folderPath, slug: candidate });
  }
}

function renderKeyValueTable(
  title: string,
  entries: Array<{ key: string; value: string; enabled?: boolean }> | undefined,
): string {
  if (!entries || entries.length === 0) return '';
  const rows = entries
    .map((entry) => `
      <tr>
        <td><code>${escapeHtml(entry.key)}</code></td>
        <td><code>${escapeHtml(entry.value)}</code></td>
        <td>${entry.enabled === false ? 'disabled' : 'enabled'}</td>
      </tr>`)
    .join('');
  return `
    <section>
      <h2>${escapeHtml(title)}</h2>
      <table>
        <thead><tr><th>Name</th><th>Value</th><th>State</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </section>`;
}

function renderBody(request: CollectionRequestItem): string {
  const body = request.body;
  if (!body || body.type === 'none') return '';

  let content: string;
  if (typeof body.content === 'string') {
    content = body.content;
  } else {
    try {
      content = JSON.stringify(body.content, null, 2);
    } catch {
      content = String(body.content ?? '');
    }
  }

  const type = body.format ? `${body.type} (${body.format})` : body.type;
  return `
    <section>
      <h2>Request body <small>${escapeHtml(type)}</small></h2>
      <pre>${escapeHtml(content)}</pre>
    </section>`;
}

function renderRequestPage(
  collection: Collection,
  flat: FlatRequest,
  title: string,
): string {
  const { request, folderPath } = flat;
  const breadcrumbs = [collection.name, ...folderPath, request.name].map(escapeHtml).join(' / ');
  const auth = request.auth && request.auth.type && request.auth.type !== 'none'
    ? `<p><strong>Auth:</strong> ${escapeHtml(request.auth.type)}</p>`
    : '';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(request.name)} — ${escapeHtml(title)}</title>
  <style>${STYLES}</style>
</head>
<body>
  <header>
    <p class="breadcrumbs">${breadcrumbs}</p>
    <h1><span class="method">${escapeHtml(request.method)}</span> ${escapeHtml(request.url)}</h1>
    ${request.description ? `<p>${escapeHtml(request.description)}</p>` : ''}
    ${auth}
  </header>
  <main>
    ${renderKeyValueTable('Headers', request.headers)}
    ${renderKeyValueTable('Query parameters', request.query)}
    ${renderBody(request)}
    ${request.doc ? `<section><h2>Notes</h2><pre>${escapeHtml(request.doc)}</pre></section>` : ''}
  </main>
  <footer><a href="../index.html">Back to ${escapeHtml(collection.name)}</a></footer>
</body>
</html>`;
}

function renderIndex(collection: Collection, requests: FlatRequest[], title: string, generatedAt?: string): string {
  const rows = requests
    .map(({ request, folderPath, slug: requestSlug }) => `
      <tr>
        <td><span class="method">${escapeHtml(request.method)}</span></td>
        <td><a href="requests/${escapeHtml(requestSlug)}.html">${escapeHtml(request.name)}</a></td>
        <td>${escapeHtml(folderPath.join(' / '))}</td>
        <td><code>${escapeHtml(request.url)}</code></td>
      </tr>`)
    .join('');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <style>${STYLES}</style>
</head>
<body>
  <header>
    <h1>${escapeHtml(title)}</h1>
    ${collection.description ? `<p>${escapeHtml(collection.description)}</p>` : ''}
    <p>${requests.length} endpoint${requests.length === 1 ? '' : 's'}</p>
  </header>
  <main>
    <table>
      <thead><tr><th>Method</th><th>Name</th><th>Folder</th><th>URL</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </main>
  <footer>${generatedAt ? `Generated ${escapeHtml(generatedAt)}` : ''}</footer>
</body>
</html>`;
}

const STYLES = `
body{font-family:system-ui,sans-serif;margin:0;line-height:1.5}
header,main,footer{max-width:1100px;margin:0 auto;padding:1rem 1.5rem}
header{border-bottom:1px solid #8884}h1{font-size:1.5rem;overflow-wrap:anywhere}
h2{font-size:1.1rem;margin-top:1.5rem}.breadcrumbs{color:#777;font-size:.85rem}
.method,code{font-family:ui-monospace,monospace}.method{font-weight:700}
table{border-collapse:collapse;width:100%;margin:1rem 0}
th,td{border:1px solid #8884;padding:.45rem .6rem;text-align:left;vertical-align:top}
pre{background:#8881;padding:1rem;overflow:auto;border-radius:.4rem}
code{overflow-wrap:anywhere}footer{color:#777;font-size:.85rem;border-top:1px solid #8884;margin-top:2rem}
`;

/**
 * Generate a deterministic docs bundle for a collection.
 * Files are sorted by path so consumers can write them in a stable order.
 */
export function generateCollectionDocs(
  collection: Collection,
  options: CollectionDocsOptions = {},
): DocsBundle {
  const title = options.title ?? collection.name;
  const requests: FlatRequest[] = [];
  flattenRequests(collection.items, [], requests, new Set());

  const files: DocsFile[] = [
    {
      path: 'index.html',
      content: renderIndex(collection, requests, title, options.generatedAt),
    },
  ];

  for (const flat of requests) {
    files.push({
      path: `requests/${flat.slug}.html`,
      content: renderRequestPage(collection, flat, title),
    });
  }

  return {
    files: files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
  };
}
