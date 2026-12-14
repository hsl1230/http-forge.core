/**
 * Workspace Skills Tests
 *
 * Verifies discovery and lookup of markdown skills under `.http-forge/skills/`.
 */

import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import {
  listWorkspaceSkills,
  readWorkspaceSkill,
} from '../infrastructure/ai/skills';

const root = '/tmp/opencode/workspace-skills-test';

function writeSkill(relPath: string, content: string): void {
  const full = path.join(root, '.http-forge', 'skills', relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('listWorkspaceSkills', () => {
  it('returns empty for a missing workspace or skills dir', () => {
    expect(listWorkspaceSkills(undefined)).toEqual([]);
    expect(listWorkspaceSkills('/nonexistent/workspace')).toEqual([]);
  });

  it('lists skills sorted by path with parsed name and description', () => {
    writeSkill('zeta.md', '---\nname: Zeta\ndescription: Last\n---\nBody');
    writeSkill('auth/login.md', '---\nname: Login flow\ndescription: Auth helper\n---\nSteps');
    writeSkill('no-frontmatter.md', 'Plain body');

    const skills = listWorkspaceSkills(root);
    expect(skills).toEqual([
      { name: 'Login flow', path: 'auth/login.md', description: 'Auth helper' },
      { name: 'no-frontmatter', path: 'no-frontmatter.md', description: '' },
      { name: 'Zeta', path: 'zeta.md', description: 'Last' },
    ]);
  });
});

describe('readWorkspaceSkill', () => {
  it('finds a skill by name or by relative path', () => {
    writeSkill('auth/login.md', '---\nname: Login flow\ndescription: Auth\n---\nRead {{authToken}}.');

    const byName = readWorkspaceSkill(root, 'Login flow');
    expect(byName).toMatchObject({ path: 'auth/login.md', name: 'Login flow' });
    expect(byName?.content).toContain('Read {{authToken}}.');

    const byPath = readWorkspaceSkill(root, 'auth/login.md');
    expect(byPath?.name).toBe('Login flow');
  });

  it('returns null for unknown or empty queries', () => {
    writeSkill('one.md', '# One');
    expect(readWorkspaceSkill(root, 'missing')).toBeNull();
    expect(readWorkspaceSkill(root, '')).toBeNull();
    expect(readWorkspaceSkill(undefined, 'one')).toBeNull();
  });
});
