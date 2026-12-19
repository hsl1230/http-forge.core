/**
 * HAR capture importer.
 *
 * Matches captured HAR requests against requests already defined in the
 * workspace. Matched captures are recorded as request history under an
 * environment whose host matches the captured URL (creating a new environment
 * when none matches). Unmatched captures are still materialized as requests in
 * a new collection, preserving the previous import behavior.
 *
 * Platform-independent: all persistence goes through injected core services.
 */

import type {
  Collection,
  CollectionFolderItem,
  CollectionItem,
  CollectionRequestItem,
  ICollectionService,
} from '../../types/collection';
import type { IEnvironmentConfigService } from '../../types/environment-config';
import type { UnifiedCollection, UnifiedFolder, UnifiedRequest } from '../../types/types';
import type { FullResponse, HistoryEntry } from '../history/history-interfaces';
import type { IRequestHistoryService } from '../history/request-history-service-interfaces';
import { buildHarCollection, type ParsedHarRequest } from './har-parser';

export interface HarImportServices {
  collection: Pick<
    ICollectionService,
    'getAllCollections' | 'createCollection' | 'createFolder' | 'createRequest' | 'getCollectionById'
  >;
  environmentConfig: Pick<
    IEnvironmentConfigService,
    | 'getEnvironmentNames'
    | 'getSelectedEnvironment'
    | 'getSharedConfig'
    | 'getResolvedEnvironment'
    | 'createEnvironment'
    | 'saveSharedConfig'
  >;
  requestHistory: Pick<IRequestHistoryService, 'addEntry' | 'saveFullResponse'>;
}

export interface HarCaptureImportOptions {
  collectionName?: string;
  generateAssertions?: boolean;
  /** Group unmatched requests into hostname folders (default: true). */
  groupByHost?: boolean;
}

export interface HarMatchedRecord {
  method: string;
  url: string;
  collectionId: string;
  collectionName: string;
  requestId: string;
  requestName: string;
  environment: string;
}

export interface HarCaptureImportResult {
  matched: HarMatchedRecord[];
  matchedCount: number;
  unmatchedRequests: ParsedHarRequest[];
  collection: Collection | null;
  createdRequestCount: number;
  environmentsCreated: string[];
}

interface ExistingRequestEntry {
  collection: Collection;
  request: CollectionRequestItem;
  folderPath: string;
}

interface PathMatchResult {
  matched: boolean;
  literalCount: number;
  constrainedCount: number;
  params: Record<string, string>;
}

export async function importHarCaptures(
  services: HarImportServices,
  requests: ParsedHarRequest[],
  options: HarCaptureImportOptions = {},
): Promise<HarCaptureImportResult> {
  const existing = flattenExistingRequests(services.collection.getAllCollections());
  const matched: HarMatchedRecord[] = [];
  const unmatched: ParsedHarRequest[] = [];
  const environmentsCreated: string[] = [];
  const envCache = new Map<string, Record<string, string>>();
  const envNameSet = new Set(services.environmentConfig.getEnvironmentNames());
  const hostEnvCache = new Map<string, string>();

  for (const request of requests) {
    const captured = parseCapturedUrl(request.url);
    const match = captured
      ? findMatchingExistingRequest(existing, request, captured)
      : undefined;

    if (!match) {
      unmatched.push(request);
      continue;
    }

    const hostname = captured?.hostname ?? '';
    const origin = captured?.origin ?? '';
    let environment = hostEnvCache.get(hostname);
    if (!environment) {
      environment = await resolveEnvironmentForHost(
        services,
        hostname,
        origin,
        match.entry.request.url,
        envNameSet,
        envCache,
        environmentsCreated,
      );
      hostEnvCache.set(hostname, environment);
    }

    recordHistory(
      services.requestHistory,
      environment,
      match.entry,
      request,
      match.params,
    );

    matched.push({
      method: request.method.toUpperCase(),
      url: request.url,
      collectionId: match.entry.collection.id,
      collectionName: match.entry.collection.name,
      requestId: match.entry.request.id,
      requestName: match.entry.request.name,
      environment,
    });
  }

  let collection: Collection | null = null;
  if (unmatched.length > 0) {
    const name = options.collectionName || 'Imported from HAR';
    const parsedCollection = buildHarCollection(
      unmatched,
      name,
      options.generateAssertions === true,
      options.groupByHost !== false,
    );
    collection = await createCollectionFromUnified(
      services.collection,
      name,
      parsedCollection,
    );
  }

  return {
    matched,
    matchedCount: matched.length,
    unmatchedRequests: unmatched,
    collection,
    createdRequestCount: collection ? countUnifiedRequests(collection) : 0,
    environmentsCreated,
  };
}

// ─── Existing request matching ────────────────────────────────────────────────

function flattenExistingRequests(collections: Collection[]): ExistingRequestEntry[] {
  const result: ExistingRequestEntry[] = [];
  const visit = (
    collection: Collection,
    items: CollectionItem[],
    names: string[],
  ): void => {
    for (const item of items) {
      if (item.type === 'request') {
        result.push({
          collection,
          request: item as CollectionRequestItem,
          folderPath: names.map(encodeFolderName).join('/'),
        });
      } else if (item.type === 'folder') {
        const folder = item as CollectionFolderItem;
        visit(collection, folder.items ?? [], [...names, folder.name]);
      }
    }
  };
  for (const collection of collections) {
    visit(collection, collection.items ?? [], []);
  }
  return result;
}

function encodeFolderName(name: string): string {
  return name.replace(/\//g, '%2F');
}

interface CapturedUrl {
  hostname: string;
  origin: string;
  segments: string[];
}

function parseCapturedUrl(rawUrl: string): CapturedUrl | null {
  try {
    const url = new URL(rawUrl);
    return {
      hostname: url.hostname.toLowerCase(),
      origin: url.origin,
      segments: splitPath(url.pathname),
    };
  } catch {
    return null;
  }
}

function splitPath(pathname: string): string[] {
  return pathname
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(safeDecode);
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function findMatchingExistingRequest(
  existing: ExistingRequestEntry[],
  request: ParsedHarRequest,
  captured: CapturedUrl,
): { entry: ExistingRequestEntry; score: number; params: Record<string, string> } | undefined {
  const method = request.method.toUpperCase();
  let best: { entry: ExistingRequestEntry; score: number; params: Record<string, string> } | undefined;

  for (const entry of existing) {
    if ((entry.request.method || 'GET').toUpperCase() !== method) continue;
    if (!hostMatchesTemplate(entry.request.url, captured.hostname)) continue;

    const template = extractTemplateParts(entry.request.url);
    const pathMatch = matchTemplatePath(template.segments, captured.segments, entry.request.params);
    if (!pathMatch.matched) continue;

    const score =
      pathMatch.literalCount * 10 +
      pathMatch.constrainedCount * 5 +
      (template.hasLiteralHost ? 5 : 0);

    if (!best || score > best.score) {
      best = { entry, score, params: pathMatch.params };
    }
  }

  return best;
}

interface TemplateParts {
  authority: string;
  segments: string[];
  hasLiteralHost: boolean;
}

function extractTemplateParts(rawUrl: string): TemplateParts {
  const withoutHash = rawUrl.split('#')[0];
  const cleaned = stripTemplateQuery(withoutHash);

  let authority = '';
  let pathname = cleaned;

  if (cleaned.includes('://')) {
    const schemeEnd = cleaned.indexOf('://') + 3;
    const slash = cleaned.indexOf('/', schemeEnd);
    authority = slash === -1 ? cleaned.slice(schemeEnd) : cleaned.slice(schemeEnd, slash);
    pathname = slash === -1 ? '/' : cleaned.slice(slash);
  } else if (!cleaned.startsWith('/')) {
    const slash = cleaned.indexOf('/');
    authority = slash === -1 ? cleaned : cleaned.slice(0, slash);
    pathname = slash === -1 ? '/' : cleaned.slice(slash);
  }

  const segments = pathname
    .split('/')
    .filter((segment) => segment.length > 0)
    .map(safeDecode);

  return {
    authority,
    segments,
    hasLiteralHost: Boolean(authority) && !authority.includes('{{'),
  };
}

/** Strip query strings while preserving an optional path segment marker `?`. */
function stripTemplateQuery(url: string): string {
  for (let i = 0; i < url.length; i++) {
    if (url[i] !== '?') continue;
    const isOptionalMarker = i === url.length - 1 || url[i + 1] === '/';
    if (!isOptionalMarker) return url.slice(0, i);
  }
  return url;
}

function hostMatchesTemplate(rawUrl: string, capturedHostname: string): boolean {
  const { authority } = extractTemplateParts(rawUrl);
  if (!authority) return true;
  if (authority.includes('{{')) return true;

  const host = authority
    .replace(/^\/\//, '')
    .split('/')[0]
    .replace(/:\d+$/, '')
    .toLowerCase();
  return host === capturedHostname;
}

function matchTemplatePath(
  templateSegments: string[],
  capturedSegments: string[],
  params: CollectionRequestItem['params'],
): PathMatchResult {
  let capturedIndex = 0;
  let literalCount = 0;
  let constrainedCount = 0;
  const capturedParams: Record<string, string> = {};

  for (const rawSegment of templateSegments) {
    let segment = rawSegment;
    let optional = false;
    if (segment.endsWith('?')) {
      optional = true;
      segment = segment.slice(0, -1);
    }

    const captured = capturedSegments[capturedIndex];

    if (segment === '*') {
      if (captured === undefined) {
        if (optional) continue;
        return { matched: false, literalCount, constrainedCount, params: capturedParams };
      }
      capturedIndex++;
      continue;
    }

    const paramName = extractParamName(segment);
    if (paramName) {
      if (captured === undefined) {
        if (optional) continue;
        return { matched: false, literalCount, constrainedCount, params: capturedParams };
      }
      if (!paramAccepts(paramName, captured, params)) {
        return { matched: false, literalCount, constrainedCount, params: capturedParams };
      }
      capturedParams[paramName] = captured;
      if (hasConstraints(params, paramName)) constrainedCount++;
      capturedIndex++;
      continue;
    }

    if (captured === undefined) {
      if (optional) continue;
      return { matched: false, literalCount, constrainedCount, params: capturedParams };
    }
    if (segment.toLowerCase() !== captured.toLowerCase()) {
      if (optional) continue;
      return { matched: false, literalCount, constrainedCount, params: capturedParams };
    }
    literalCount++;
    capturedIndex++;
  }

  return {
    matched: capturedIndex === capturedSegments.length,
    literalCount,
    constrainedCount,
    params: capturedParams,
  };
}

function extractParamName(segment: string): string | undefined {
  if (segment.startsWith(':') && segment.length > 1) return segment.slice(1);
  const doubleBrace = /^\{\{\s*([^{}]+?)\s*\}\}$/.exec(segment);
  if (doubleBrace) return doubleBrace[1];
  const singleBrace = /^\{([^{}]+)\}$/.exec(segment);
  if (singleBrace) return singleBrace[1];
  return undefined;
}

function getParamConfig(
  params: CollectionRequestItem['params'],
  name: string,
): { enum?: string[]; pattern?: string; required?: boolean } | undefined {
  const value = params?.[name];
  if (!value || typeof value !== 'object') return undefined;
  return value;
}

function hasConstraints(params: CollectionRequestItem['params'], name: string): boolean {
  const config = getParamConfig(params, name);
  return Boolean(config?.enum?.length || config?.pattern);
}

function paramAccepts(
  name: string,
  captured: string,
  params: CollectionRequestItem['params'],
): boolean {
  const config = getParamConfig(params, name);
  if (!config) return true;
  if (Array.isArray(config.enum) && config.enum.length > 0) {
    const accepted = config.enum.some(
      (value) => String(value).toLowerCase() === captured.toLowerCase(),
    );
    if (!accepted) return false;
  }
  if (typeof config.pattern === 'string' && config.pattern) {
    try {
      if (!new RegExp(config.pattern).test(captured)) return false;
    } catch {
      // Ignore invalid patterns from imported specs.
    }
  }
  return true;
}

// ─── Environment resolution ──────────────────────────────────────────────────

async function resolveEnvironmentForHost(
  services: HarImportServices,
  hostname: string,
  origin: string,
  requestUrlTemplate: string,
  envNameSet: Set<string>,
  envCache: Map<string, Record<string, string>>,
  environmentsCreated: string[],
): Promise<string> {
  const selected = services.environmentConfig.getSelectedEnvironment();
  const envNames = services.environmentConfig.getEnvironmentNames();
  const hostVars = extractHostVariables(requestUrlTemplate);

  const getVariables = (name: string): Record<string, string> => {
    const cached = envCache.get(name);
    if (cached) return cached;
    let variables: Record<string, string> = {};
    try {
      const resolved = services.environmentConfig.getResolvedEnvironment(name);
      if (resolved?.variables) {
        variables = resolved.variables;
      } else {
        const shared = services.environmentConfig.getSharedConfig();
        variables = shared?.environments?.[name]?.variables ?? {};
      }
    } catch {
      const shared = services.environmentConfig.getSharedConfig();
      variables = shared?.environments?.[name]?.variables ?? {};
    }
    envCache.set(name, variables);
    return variables;
  };

  if (hostname) {
    const exactMatches: string[] = [];
    const anyMatches: string[] = [];

    for (const name of envNames) {
      const variables = getVariables(name);
      const hostVarMatched = hostVars.some((varName) =>
        urlValueMatchesHost(variables[varName], hostname),
      );
      if (hostVarMatched) exactMatches.push(name);
      if (Object.values(variables).some((value) => urlValueMatchesHost(value, hostname))) {
        anyMatches.push(name);
      }
    }

    const candidates = exactMatches.length > 0 ? exactMatches : anyMatches;
    if (candidates.length > 0) {
      if (candidates.includes(selected)) return selected;
      return candidates[0];
    }
  }

  if (!hostname) {
    return selected || envNames[0] || 'dev';
  }

  const baseName = sanitizeEnvironmentName(hostname);
  let name = baseName;
  let suffix = 2;
  while (envNameSet.has(name)) {
    name = `${baseName}-${suffix++}`;
  }

  await services.environmentConfig.createEnvironment(name);
  const shared = services.environmentConfig.getSharedConfig();
  if (shared) {
    shared.environments = shared.environments ?? {};
    shared.environments[name] = shared.environments[name] ?? { variables: {} };
    shared.environments[name].variables = {
      ...(shared.environments[name].variables ?? {}),
      ...(origin ? { baseUrl: origin } : {}),
    };
    services.environmentConfig.saveSharedConfig(shared);
  }

  envNameSet.add(name);
  envCache.set(name, {
    ...(services.environmentConfig.getSharedConfig()?.environments?.[name]?.variables ?? {}),
  });
  environmentsCreated.push(name);
  return name;
}

function extractHostVariables(rawUrlTemplate: string): string[] {
  const { authority } = extractTemplateParts(rawUrlTemplate);
  const vars: string[] = [];
  const regex = /\{\{\s*([^{}]+?)\s*\}\}/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(authority)) !== null) {
    vars.push(match[1]);
  }
  return vars;
}

function urlValueMatchesHost(value: string | undefined, hostname: string): boolean {
  if (!value || typeof value !== 'string' || !value.includes('://')) return false;
  try {
    return new URL(value).hostname.toLowerCase() === hostname.toLowerCase();
  } catch {
    return false;
  }
}

function sanitizeEnvironmentName(hostname: string): string {
  const cleaned = hostname
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return cleaned || 'captured-api';
}

// ─── History persistence ─────────────────────────────────────────────────────

function recordHistory(
  history: HarImportServices['requestHistory'],
  environment: string,
  entry: ExistingRequestEntry,
  request: ParsedHarRequest,
  params: Record<string, string>,
): void {
  const requestPath = [entry.collection.id, entry.folderPath]
    .filter((part) => Boolean(part))
    .join('/');
  const method = request.method.toUpperCase();
  const headers = headersToRecord(request.headers);
  const query = keyValuesToRecord(request.query);
  const responseHeaders = responseHeadersToRecord(request.responseHeaders);
  const status = typeof request.responseStatus === 'number' ? request.responseStatus : 0;
  const statusText = request.responseStatusText ?? '';
  const time = request.responseTimeMs ?? 0;
  const body = request.body ?? null;

  const historyEntry = history.addEntry(
    environment,
    requestPath,
    entry.request.id,
    method,
    {
      ticket: null,
      branch: 'unknown',
      environment,
      sentRequest: {
        url: request.url,
        method,
        headers,
        body,
        params,
        query,
      },
      originalConfig: {
        method: entry.request.method || method,
        path: entry.request.url || request.url,
        params,
        query,
        headers,
        body: entry.request.body ?? body,
      },
      ...(entry.request.settings ? { settings: entry.request.settings } : {}),
      ...(entry.request.scripts
        ? {
            scripts: {
              ...(entry.request.scripts.preRequest !== undefined
                ? { preRequest: entry.request.scripts.preRequest }
                : {}),
              ...(entry.request.scripts.postResponse !== undefined
                ? { postResponse: entry.request.scripts.postResponse }
                : {}),
            },
          }
        : {}),
      response: {
        status,
        statusText,
        time,
      },
    },
  );

  const fullResponse: FullResponse = {
    timestamp: Date.now(),
    status,
    statusText,
    headers: responseHeaders,
    cookies: (request.responseCookies ?? []).map((cookie) => ({
      name: cookie.key,
      value: cookie.value,
    })),
    body: parseResponseBody(request.responseBody, request.responseContentType),
    time,
  };

  history.saveFullResponse(
    environment,
    requestPath,
    entry.request.id,
    historyEntry.id,
    fullResponse,
  );
}

function headersToRecord(
  headers: Array<{ key: string; value: string; enabled: boolean }> | undefined,
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const header of headers ?? []) {
    if (header.enabled === false) continue;
    record[header.key] = header.value;
  }
  return record;
}

function keyValuesToRecord(
  entries: Array<{ key: string; value: string; enabled: boolean }> | undefined,
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const entry of entries ?? []) {
    if (entry.enabled === false) continue;
    record[entry.key] = entry.value;
  }
  return record;
}

function responseHeadersToRecord(
  headers: Array<{ key: string; value: string; enabled: boolean }> | undefined,
): Record<string, string | string[]> {
  const record: Record<string, string | string[]> = {};
  for (const header of headers ?? []) {
    const existing = record[header.key];
    if (existing === undefined) {
      record[header.key] = header.value;
    } else if (Array.isArray(existing)) {
      existing.push(header.value);
    } else {
      record[header.key] = [existing, header.value];
    }
  }
  return record;
}

function parseResponseBody(body: string | undefined, contentType: string | undefined): unknown {
  if (body === undefined) return null;
  if ((contentType ?? '').toLowerCase().includes('json')) {
    try {
      return JSON.parse(body);
    } catch {
      return body;
    }
  }
  return body;
}

// ─── Unmatched collection creation ───────────────────────────────────────────

async function createCollectionFromUnified(
  collectionService: HarImportServices['collection'],
  name: string,
  parsed: UnifiedCollection,
): Promise<Collection> {
  const created = await collectionService.createCollection(name);
  await hydrateUnifiedItems(collectionService, created.id, undefined, parsed.items);
  return collectionService.getCollectionById(created.id) ?? created;
}

async function hydrateUnifiedItems(
  collectionService: HarImportServices['collection'],
  collectionId: string,
  parentId: string | undefined,
  items: Array<UnifiedFolder | UnifiedRequest>,
): Promise<void> {
  for (const item of items) {
    if (item.type === 'folder') {
      const folder = await collectionService.createFolder({
        collectionId,
        parentId,
        name: item.name,
      });
      await hydrateUnifiedItems(collectionService, collectionId, folder.id, item.items ?? []);
    } else if (item.type === 'request') {
      await createHydratedRequest(collectionService, collectionId, parentId, item);
    }
  }
}

async function createHydratedRequest(
  collectionService: HarImportServices['collection'],
  collectionId: string,
  parentId: string | undefined,
  request: UnifiedRequest,
): Promise<void> {
  await collectionService.createRequest({
    collectionId,
    parentId,
    name: request.name,
    method: request.method,
    url: request.url,
    ...(request.headers?.length ? { headers: request.headers } : {}),
    ...(request.query?.length ? { query: request.query } : {}),
    ...(request.body ? { body: request.body } : {}),
    ...(request.params ? { params: request.params } : {}),
    ...(request.scripts?.postResponse ? { scripts: request.scripts } : {}),
  });
}

function countUnifiedRequests(collection: Collection): number {
  let count = 0;
  const visit = (items: CollectionItem[]): void => {
    for (const item of items) {
      if (item.type === 'request') count++;
      else if (item.type === 'folder') visit(item.items ?? []);
    }
  };
  visit(collection.items);
  return count;
}
