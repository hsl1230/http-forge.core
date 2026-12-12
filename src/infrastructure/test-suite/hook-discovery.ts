import * as fs from 'fs';
import * as path from 'path';
import { migrateLegacyNodeScripts } from './legacy-node-scripts';

/**
 * Resolve a hook suite file path at a given folder level, supporting both
 * flat (`_setup.suite.json`) and directory (`_setup/suite.json`) formats.
 * Returns null when no hook exists at that level.
 */
export function resolveHookPath(suitesDir: string, folder: string, hookName: '_setup' | '_teardown'): string | null {
  const dir = folder ? path.join(suitesDir, ...folder.split('/').filter(Boolean)) : suitesDir;
  const flat = path.join(dir, `${hookName}.suite.json`);
  const dirFmt = path.join(dir, hookName, 'suite.json');
  if (fs.existsSync(flat)) return flat;
  if (fs.existsSync(dirFmt)) return dirFmt;
  return null;
}

/**
 * Discover the hook chain for a suite contained in `containingFolder`.
 * Setups are returned root-first; teardowns leaf-first (reverse).
 */
export function discoverHookChain(
  suitesDir: string,
  containingFolder: string,
): { setups: string[]; teardowns: string[] } {
  const segments = (containingFolder || '').split('/').filter(Boolean);
  const folders: string[] = [''];
  let cur = '';
  for (const seg of segments) {
    cur = cur ? `${cur}/${seg}` : seg;
    folders.push(cur);
  }

  const setups: string[] = [];
  for (const f of folders) {
    const p = resolveHookPath(suitesDir, f, '_setup');
    if (p) setups.push(p);
  }

  const teardowns: string[] = [];
  for (let i = folders.length - 1; i >= 0; i--) {
    const p = resolveHookPath(suitesDir, folders[i], '_teardown');
    if (p) teardowns.push(p);
  }

  return { setups, teardowns };
}

export function loadSuiteFromFile(filePath: string): any {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return undefined;
  }
}
