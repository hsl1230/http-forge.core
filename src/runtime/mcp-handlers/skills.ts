import { listWorkspaceSkills, readWorkspaceSkill } from '../../infrastructure/ai/skills';
import type { McpToolHandler } from './types';
import { GENERIC_TOOL_NAMES } from '../mcp-tool-schemas';

export const skillHandlers: McpToolHandler[] = [
  {
    toolNames: [GENERIC_TOOL_NAMES.listSkills],
    async handle({ services }) {
      const workspaceFolder = services.workspaceFolder;
      const skills = listWorkspaceSkills(workspaceFolder);
      if (skills.length === 0) {
        return {
          skills: [],
          message: 'No skills found. Create .http-forge/skills/ and add .md files.',
        };
      }
      return { skills, count: skills.length };
    },
  },
  {
    toolNames: [GENERIC_TOOL_NAMES.getSkill],
    async handle({ args, services }) {
      const skillName = typeof args.name === 'string' ? args.name.trim() : '';
      if (!skillName) throw new Error('"name" is required');

      const skill = readWorkspaceSkill(services.workspaceFolder, skillName);
      if (!skill) throw new Error(`Skill "${skillName}" not found`);
      return { name: skill.name, path: skill.path, content: skill.content };
    },
  },
];
