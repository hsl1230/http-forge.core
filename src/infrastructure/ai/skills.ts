/**
 * Workspace Skills
 *
 * Single Responsibility: discover and read the reusable agent skill files under
 * `.http-forge/skills/`. Skills are markdown files with optional YAML-ish
 * frontmatter (`name:` / `description:`). Shared by the MCP skill handlers, the
 * CLI `skills` command, and the extension skills picker.
 */

import * as fs from 'fs';
import * as path from 'path';

export interface WorkspaceSkill {
    /** Skill name (frontmatter `name:`, falling back to the file name). */
    name: string;
    /** Path relative to `.http-forge/skills/`. */
    path: string;
    /** Frontmatter `description:`, or ''. */
    description: string;
}

export interface WorkspaceSkillContent extends WorkspaceSkill {
    /** Raw markdown content of the skill file. */
    content: string;
}

/** Directory holding workspace skills. */
export function workspaceSkillsDir(workspaceFolder: string): string {
    return path.join(workspaceFolder, '.http-forge', 'skills');
}

/** List every skill markdown file under `.http-forge/skills/` (sorted by path). */
export function listWorkspaceSkills(workspaceFolder?: string): WorkspaceSkill[] {
    if (!workspaceFolder) return [];
    const skillsDir = workspaceSkillsDir(workspaceFolder);
    if (!fs.existsSync(skillsDir)) return [];

    const skills: WorkspaceSkill[] = [];
    walkMarkdown(skillsDir, (full) => {
        try {
            const content = fs.readFileSync(full, 'utf-8');
            skills.push({
                name: readFrontmatterField(content, 'name') || path.basename(full, '.md'),
                path: path.relative(skillsDir, full).split(path.sep).join('/'),
                description: readFrontmatterField(content, 'description') || '',
            });
        } catch {
            // Skip unreadable skill files.
        }
    });
    return skills.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Read a skill by its display name OR relative path. Returns null when no
 * matching skill exists.
 */
export function readWorkspaceSkill(
    workspaceFolder: string | undefined,
    nameOrPath: string
): WorkspaceSkillContent | null {
    if (!workspaceFolder) return null;
    const query = nameOrPath.trim();
    if (!query) return null;
    const skillsDir = workspaceSkillsDir(workspaceFolder);
    const skills = listWorkspaceSkills(workspaceFolder);

    const match =
        skills.find((skill) => skill.path === query) ??
        skills.find((skill) => skill.name === query) ??
        skills.find((skill) => skill.name.toLowerCase() === query.toLowerCase());
    if (!match) return null;

    try {
        const full = path.join(skillsDir, match.path);
        const content = fs.readFileSync(full, 'utf-8');
        return { ...match, content };
    } catch {
        return null;
    }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function walkMarkdown(dir: string, visit: (fullPath: string) => void): void {
    let entries: fs.Dirent[];
    try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
        return;
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walkMarkdown(full, visit);
        else if (entry.name.endsWith('.md') && !/^readme\.md$/i.test(entry.name)) visit(full);
    }
}

function readFrontmatterField(content: string, field: string): string {
    const match = content.match(new RegExp(`^${field}:\\s*(.+)$`, 'm'));
    return match ? match[1].trim() : '';
}
