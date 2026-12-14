import * as path from 'path';

/**
 * Project-local state shared by every HTTP Forge client (VS Code, CLI, MCP).
 *
 * Lives in the gitignored cache so it never shows up as a project change, and
 * is written/read by all clients — currently the selected environment, so a
 * suite run launched from the CLI starts in the same environment as the one
 * selected in VS Code.
 */
export function getProjectStatePath(workspaceFolder: string): string {
    return path.join(workspaceFolder, '.http-forge', '.cache', 'state.json');
}
