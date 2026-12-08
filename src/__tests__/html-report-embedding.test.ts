import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ConfigService } from '../infrastructure/config/config-service';
import { ResultStorageService } from '../infrastructure/test-suite/result-storage-service';
import type { ExecutionResult } from '../types/types';

const workspaces: string[] = [];

afterEach(() => {
  for (const workspace of workspaces.splice(0)) {
    fs.rmSync(workspace, { recursive: true, force: true });
  }
});

function result(requestId: string): ExecutionResult {
  return {
    requestId,
    name: 'GET MENU/menu',
    executedRequest: {
      url: 'https://telus.example/TELUS/T7.3/R/ENG/MENU/menu',
      method: 'GET',
      headers: {},
      body: { type: 'none', content: null },
      params: {},
      query: {},
    },
    response: {
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      cookies: [],
      body: '{"ok":true}',
      time: 1,
      size: 11,
    },
    duration: 1,
    timestamp: Date.now(),
    passed: true,
    assertions: [],
    collectionName: 'page-composition',
    folderPath: '',
    groupPath: '',
    groupType: 'folder',
  };
}

describe('HTML report detail embedding', () => {
  it('embeds detail for request ids containing path separators', async () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-report-embed-'));
    workspaces.push(workspace);

    const storage = new ResultStorageService(new ConfigService(workspace));
    await storage.initializeRun('suite-1', 'Suite', 'dev', {
      iterations: 1,
      delayBetweenRequests: 0,
      stopOnError: false,
    });
    // The writer sanitizes this id for the result filename; readers must match.
    await storage.saveResult(1, result('get:T7:T2:1:5/menu/menuzone'));

    const reportPath = await storage.finalizeRun('completed', true);
    expect(reportPath).toBeTruthy();

    const html = fs.readFileSync(reportPath!, 'utf-8');
    const match = html.match(/<script id="hf-details" type="application\/json">([\s\S]*?)<\/script>/);
    expect(match).toBeTruthy();
    const details = JSON.parse(match![1]) as {
      items: Record<string, { d: { url?: string } | null; embed: boolean }>;
    };
    const embedded = Object.values(details.items).find((entry) => entry.d?.url?.includes('/MENU/menu'));

    expect(embedded).toBeTruthy();
    expect(embedded!.d).not.toBeNull();
  });
});
