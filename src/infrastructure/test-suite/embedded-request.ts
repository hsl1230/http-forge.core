/**
 * Embedded suite-request loading.
 *
 * Folder-based suites store each request as `<suiteDir>/<slug>/request.json`
 * plus `scripts/pre-request.js` / `scripts/post-response.js`. Both the suite
 * store (single-suite runs) and the composite builder (multi-suite runs) must
 * resolve the same data, so the loader lives here.
 */
import * as fs from 'fs';
import * as path from 'path';
import { readScriptsFromDir } from '../collection/folder-io';
import type { CollectionRequest } from '../../types/types';

/**
 * Load a suite request's embedded copy (request.json + scripts).
 * Returns `undefined` when the request is not embedded or cannot be read.
 */
export function loadEmbeddedRequest(
    suiteDir: string | undefined,
    slug: string | undefined
): CollectionRequest | undefined {
    if (!suiteDir || !slug) {
        return undefined;
    }

    const requestPath = path.join(suiteDir, slug, 'request.json');
    if (!fs.existsSync(requestPath)) {
        return undefined;
    }

    try {
        const request = JSON.parse(fs.readFileSync(requestPath, 'utf-8')) as CollectionRequest;
        const scripts = readScriptsFromDir(path.join(suiteDir, slug, 'scripts'));
        if (scripts) {
            request.scripts = scripts;
        }
        return request;
    } catch {
        return undefined;
    }
}
