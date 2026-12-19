/**
 * MCP resources (B-08): bounded, documented URI scheme for read-only context.
 *
 * URIs:
 *   http-forge://collections/<id>   collection summary + bounded request list
 *   http-forge://suites/<id>        suite summary + bounded node list
 *   http-forge://runs/latest        most recent in-memory run summary
 *   http-forge://runs/<id>          one in-memory run summary
 *
 * Payloads are redacted and byte-bounded using the shared MCP boundary helpers.
 */

import * as fs from 'fs';
import * as path from 'path';
import type { ICollectionService } from '../types/collection';
import type { ITestSuiteService } from '../infrastructure/test-suite/interfaces';
import type { McpRunStore } from './mcp-run-store';
import { flattenRequests } from './mcp-collection-utils';
import { redactMcpResult } from './mcp-result-redaction';
import { applyMcpOutputBudget } from './mcp-output-budget';

export const MCP_RESOURCE_SCHEME = 'http-forge://';
const MAX_RESOURCE_BYTES = 16 * 1024;

export interface McpResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
}

export interface McpResourceContent {
  uri: string;
  mimeType: string;
  text: string;
}

export interface McpResourceContext {
  collectionService: ICollectionService;
  testSuiteService?: ITestSuiteService;
  runStore?: McpRunStore;
  workspaceFolder?: string;
}

function boundedJson(value: unknown): string {
  const redacted = redactMcpResult(value);
  const bounded = applyMcpOutputBudget(redacted, MAX_RESOURCE_BYTES);
  return JSON.stringify(bounded, null, 2);
}

/** List resources available in this workspace/profile. Deterministic order, bounded count. */
export async function listMcpResources(ctx: McpResourceContext): Promise<McpResourceDef[]> {
  const resources: McpResourceDef[] = [
    {
      uri: `${MCP_RESOURCE_SCHEME}docs/agent-guide`,
      name: 'HTTP Forge agent guide',
      description: 'Workspace .http-forge/AGENTS.md guide, when present.',
      mimeType: 'text/markdown',
    },
  ];
  for (const col of ctx.collectionService.getAllCollections().slice(0, 100)) {
    resources.push({
      uri: `${MCP_RESOURCE_SCHEME}collections/${encodeURIComponent(col.id)}`,
      name: `Collection: ${col.name}`,
      description: `Summary and bounded request list for collection "${col.name}".`,
      mimeType: 'application/json',
    });
  }
  if (ctx.testSuiteService) {
    const suites = await ctx.testSuiteService.getAllSuites();
    for (const suite of suites.slice(0, 100)) {
      resources.push({
        uri: `${MCP_RESOURCE_SCHEME}suites/${encodeURIComponent(suite.id)}`,
        name: `Suite: ${suite.name}`,
        description: `Summary and bounded node list for suite "${suite.name}".`,
        mimeType: 'application/json',
      });
    }
  }
  if (ctx.runStore) {
    resources.push({
      uri: `${MCP_RESOURCE_SCHEME}runs/latest`,
      name: 'Latest MCP run',
      description: 'Summary of the most recent in-memory run.',
      mimeType: 'application/json',
    });
  }
  return resources;
}

function parseResourceUri(uri: string): string[] {
  if (!uri.startsWith(MCP_RESOURCE_SCHEME)) throw new Error(`Unsupported resource URI: ${uri}`);
  return uri.slice(MCP_RESOURCE_SCHEME.length).split('/').filter(Boolean);
}

/** Read one resource by URI. Throws a descriptive error for unknown resources. */
export async function readMcpResource(uri: string, ctx: McpResourceContext): Promise<McpResourceContent> {
  const parts = parseResourceUri(uri);
  if (parts[0] === 'docs' && parts[1] === 'agent-guide') {
    if (!ctx.workspaceFolder) throw new Error('Workspace folder is unavailable for the agent guide resource.');
    const file = path.join(ctx.workspaceFolder, '.http-forge', 'AGENTS.md');
    const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : '# HTTP Forge agent guide\nNo .http-forge/AGENTS.md found.';
    return { uri, mimeType: 'text/markdown', text: text.slice(0, MAX_RESOURCE_BYTES) };
  }
  if (parts[0] === 'collections' && parts[1]) {
    const id = decodeURIComponent(parts[1]);
    const collection = ctx.collectionService.getAllCollections().find((c) => c.id === id || c.name === id);
    if (!collection) throw new Error(`Resource not found: ${uri}`);
    return {
      uri,
      mimeType: 'application/json',
      text: boundedJson({
        collection: { id: collection.id, name: collection.name, description: collection.description ?? '' },
        requestCount: flattenRequests(collection).length,
        requests: flattenRequests(collection).slice(0, 100).map(({ request }) => ({
          id: request.id, name: request.name, method: request.method, url: request.url ?? '',
        })),
      }),
    };
  }
  if (parts[0] === 'suites' && parts[1]) {
    if (!ctx.testSuiteService) throw new Error('Test suite service is unavailable.');
    const id = decodeURIComponent(parts[1]);
    const suites = await ctx.testSuiteService.getAllSuites();
    const suite = suites.find((s) => s.id === id || s.name === id);
    if (!suite) throw new Error(`Resource not found: ${uri}`);
    return {
      uri,
      mimeType: 'application/json',
      text: boundedJson({
        suite: { id: suite.id, name: suite.name, description: suite.description ?? '' },
        nodeCount: suite.nodes?.length ?? 0,
        nodes: (suite.nodes ?? []).slice(0, 100),
      }),
    };
  }
  if (parts[0] === 'runs') {
    if (!ctx.runStore) throw new Error('Run store is unavailable.');
    const run = parts[1] === 'latest'
      ? [...ctx.runStore.values()].sort((a, b) => b.startedAt - a.startedAt)[0]
      : ctx.runStore.get(parts[1] ?? '');
    if (!run) throw new Error(`Resource not found: ${uri}`);
    return {
      uri,
      mimeType: 'application/json',
      text: boundedJson({
        runId: run.id,
        status: run.status,
        suiteName: run.suiteName,
        progress: run.progress,
        summary: run.summary,
        failedRequestCount: run.failedRequests.length,
      }),
    };
  }
  throw new Error(`Resource not found: ${uri}`);
}
