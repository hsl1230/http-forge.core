#!/usr/bin/env node
// F-03 smoke checklist helper: checks local CLI surfaces without calling any API.
import { spawnSync } from 'node:child_process';

const checks = [
  ['--version'],
  ['diagnose', '--help'],
  ['validate-response', '--help'],
  ['maintain', '--help'],
  ['schedule', '--help'],
  ['mcp', '--help'],
];

let failed = 0;
for (const args of checks) {
  const result = spawnSync('http-forge', args, { encoding: 'utf8', shell: process.platform === 'win32' });
  const ok = result.status === 0 && !result.error;
  console.log(`${ok ? 'ok' : 'FAIL'} http-forge ${args.join(' ')}`);
  if (!ok) failed++;
}
if (failed > 0) {
  console.error(`${failed} smoke check(s) failed.`);
  process.exit(1);
}
console.log('Smoke checks passed. See docs/developer/AGENT-INTEGRATION.md for the full checklist.');
