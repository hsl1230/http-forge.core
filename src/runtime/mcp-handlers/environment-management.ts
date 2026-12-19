/**
 * Environment management tool handlers — list/create/delete environments and
 * set/unset variables and globals.
 */

import { GENERIC_TOOL_NAMES } from '../mcp-tool-schemas';
import { badRequest } from './helpers';
import {
  assertPreviewFresh,
  buildDeletePreview,
  buildPreview,
  previewHashOf,
  recordAppliedMutation,
} from './mutation-preview';
import type { McpToolHandler } from './types';

export const environmentManagementHandlers: McpToolHandler[] = [
  {
    toolNames: [GENERIC_TOOL_NAMES.listEnvironments],
    handle({ services }) {
      const envs = services.environmentConfig.getAllEnvironments();
      const active = services.environmentConfig.getSelectedEnvironment();
      return {
        environments: envs.map((e) => ({
          name: e.name,
          active: e.active,
          variableKeys: Object.keys(e.variables),
        })),
        active,
      };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.getEnvironmentVariables],
    handle({ args, services }) {
      const envName =
        typeof args.environment === 'string' && args.environment.trim()
          ? args.environment.trim()
          : services.environmentConfig.getSelectedEnvironment();
      const resolved = services.environmentConfig.getResolvedEnvironment(envName);
      if (!resolved) throw badRequest(`environment "${envName}" not found`);
      const shared = services.environmentConfig.getSharedConfig();
      const fileVariables = shared?.environments?.[envName]?.variables ?? {};
      const sessionOverrides = services.environmentConfig.getEnvironmentVariableLocals();
      return {
        environment: envName,
        active: services.environmentConfig.getSelectedEnvironment() === envName,
        fileVariables,
        sessionOverrides,
        resolved: resolved.variables,
      };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.selectEnvironment],
    async handle({ args, services }) {
      const envName = typeof args.environment === 'string' ? args.environment.trim() : '';
      if (!envName) throw badRequest('"environment" is required');
      await services.environmentConfig.setSelectedEnvironment(envName);
      return { selected: true, environment: envName };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.createEnvironment],
    async handle({ args, services }) {
      const name = typeof args.name === 'string' ? args.name.trim() : '';
      if (!name) throw badRequest('"name" is required');
      const vars = (args.variables && typeof args.variables === 'object'
        ? args.variables as Record<string, string>
        : {});
      const audit = { tool: 'create_environment', target: name };
      const hashParts = ['create_environment', name, vars];
      if (args.dryRun === true) {
        return buildPreview({
          target: { environment: name },
          before: { environments: services.environmentConfig.getAllEnvironments().map((e) => e.name) },
          after: { environment: name, variables: vars },
          hashParts,
        });
      }
      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, audit);
      await services.environmentConfig.createEnvironment(name);
      // Optionally set initial variables
      if (args.variables && typeof args.variables === 'object') {
        const shared = services.environmentConfig.getSharedConfig();
        if (shared) {
          shared.environments = shared.environments ?? {};
          shared.environments[name] = { ...(shared.environments[name] ?? {}), variables: { ...(shared.environments[name]?.variables ?? {}), ...vars } };
          services.environmentConfig.saveSharedConfig(shared);
        }
      }
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return { created: true, environment: name };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.deleteEnvironment],
    async handle({ args, services }) {
      const envName = typeof args.environment === 'string' ? args.environment.trim() : '';
      if (!envName) throw badRequest('"environment" is required');
      const audit = { tool: 'delete_environment', target: envName };
      const hashParts = ['delete_environment', envName];
      if (args.dryRun === true) {
        const env = services.environmentConfig.getAllEnvironments().find((e) => e.name === envName);
        return buildDeletePreview({
          target: { environment: envName },
          removed: { name: envName, variableKeys: env ? Object.keys(env.variables ?? {}) : [] },
          hashParts,
        });
      }
      if (args.confirm !== true) throw badRequest('"confirm" must be true to delete an environment');
      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, audit);
      const active = services.environmentConfig.getSelectedEnvironment();
      await services.environmentConfig.deleteEnvironment(envName);
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return { deleted: true, environment: envName, newActive: active === envName ? undefined : active };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.setEnvironmentVariable],
    async handle({ args, services }) {
      const key = typeof args.key === 'string' ? args.key.trim() : '';
      const value = typeof args.value === 'string' ? args.value : String(args.value ?? '');
      if (!key) throw badRequest('"key" is required');
      const envName =
        typeof args.environment === 'string' && args.environment.trim()
          ? args.environment.trim()
          : services.environmentConfig.getSelectedEnvironment();
      const scope = args.scope === 'permanent' ? 'permanent' : 'session';
      const audit = { tool: 'set_environment_variable', target: `${envName}:${key}` };
      const hashParts = ['set_environment_variable', envName, key, value, scope];
      if (args.dryRun === true) {
        return buildPreview({
          target: { environment: envName, key, scope },
          before: { [key]: '' },
          after: { [key]: value },
          hashParts,
        });
      }
      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, audit);
      if (scope === 'permanent') {
        const shared = services.environmentConfig.getSharedConfig();
        if (shared) {
          shared.environments = shared.environments ?? {};
          shared.environments[envName] = shared.environments[envName] ?? { variables: {} };
          shared.environments[envName].variables = shared.environments[envName].variables ?? {};
          shared.environments[envName].variables[key] = value;
          services.environmentConfig.saveSharedConfig(shared);
        }
      } else {
        services.environmentConfig.setEnvironmentVariable(key, value, envName);
      }
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return { set: true, key, environment: envName, scope };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.unsetEnvironmentVariable],
    async handle({ args, services }) {
      const key = typeof args.key === 'string' ? args.key.trim() : '';
      if (!key) throw badRequest('"key" is required');
      const envName =
        typeof args.environment === 'string' && args.environment.trim()
          ? args.environment.trim()
          : services.environmentConfig.getSelectedEnvironment();
      const audit = { tool: 'unset_environment_variable', target: `${envName}:${key}` };
      const hashParts = ['unset_environment_variable', envName, key];
      if (args.dryRun === true) {
        const resolved = services.environmentConfig.getResolvedEnvironment(envName);
        return buildDeletePreview({
          target: { environment: envName, key },
          removed: { [key]: resolved?.variables?.[key] ?? '' },
          hashParts: hashParts,
        });
      }
      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, audit);
      services.environmentConfig.deleteEnvironmentVariable(key, envName);
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return { unset: true, key, environment: envName };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.setGlobalVariable],
    async handle({ args, services }) {
      const key = typeof args.key === 'string' ? args.key.trim() : '';
      const value = typeof args.value === 'string' ? args.value : String(args.value ?? '');
      if (!key) throw badRequest('"key" is required');
      const scope = args.scope === 'permanent' ? 'permanent' : 'session';
      const audit = { tool: 'set_global_variable', target: key };
      const hashParts = ['set_global_variable', key, value, scope];
      if (args.dryRun === true) {
        return buildPreview({
          target: { global: key, scope },
          before: { [key]: '' },
          after: { [key]: value },
          hashParts,
        });
      }
      const previewHash = previewHashOf(hashParts);
      await assertPreviewFresh(args, previewHash, services, audit);
      if (scope === 'permanent') {
        const shared = services.environmentConfig.getSharedConfig();
        if (shared) {
          shared.globalVariables = shared.globalVariables ?? {};
          shared.globalVariables[key] = value;
          services.environmentConfig.saveSharedConfig(shared);
        }
      } else {
        services.environmentConfig.setGlobalVariable(key, value);
      }
      await recordAppliedMutation(services, audit, previewHash, args.previewHash === previewHash);
      return { set: true, key, scope };
    },
  },

  {
    toolNames: [GENERIC_TOOL_NAMES.getGlobals],
    handle({ services }) {
      return { globals: services.environmentConfig.getGlobalVariables() };
    },
  },
];
