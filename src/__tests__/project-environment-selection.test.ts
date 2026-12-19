/**
 * Project-shared environment selection.
 *
 * The selected environment must be consistent across clients (VS Code, CLI,
 * MCP) so the same suite run against the same workspace resolves the same
 * backends. It is persisted to a project-local store shared by all clients,
 * with the VS Code workspace store kept as a legacy fallback.
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { EnvironmentConfigService } from '../infrastructure/environment/environment-config-service';
import { getProjectStatePath } from '../infrastructure/config/project-state';
import { createNodeContainer } from '../runtime/node-bootstrap';

function fakeStore(initial: Record<string, unknown> = {}) {
    const data = new Map<string, unknown>(Object.entries(initial));
    return {
        data,
        get<T>(key: string, def?: T): T | undefined {
            return data.has(key) ? (data.get(key) as T) : def;
        },
        async update(key: string, value: unknown): Promise<void> {
            data.set(key, value);
        },
    };
}

function createService(workspaceStore?: any, projectStore?: any): EnvironmentConfigService {
    const configService: any = {
        getEnvironmentsPath: () => '/tmp/hf-project-selection-envs',
        getHistoryPath: () => '/tmp/hf-project-selection-history',
    };
    const svc = new EnvironmentConfigService(
        '/tmp/hf-project-selection',
        workspaceStore,
        configService,
        undefined,
        undefined,
        false,
        projectStore
    );
    (svc as any).sharedConfig = {
        globalVariables: {},
        defaultHeaders: {},
        environments: { dev: { variables: {} }, sit: { variables: {} } },
    };
    (svc as any).localConfig = { credentials: {}, variables: {} };
    return svc;
}

describe('project-shared environment selection', () => {
    const workspaces: string[] = [];

    afterEach(() => {
        for (const workspace of workspaces) {
            fs.rmSync(workspace, { recursive: true, force: true });
        }
        workspaces.length = 0;
    });

    it('restores the selected environment from the project store', () => {
        const svc = createService(undefined, fakeStore({ 'httpForge.selectedEnvironment': 'sit' }));

        expect(svc.getSelectedEnvironment()).toBe('sit');
    });

    it('prefers the project store over the VS Code workspace store', () => {
        const svc = createService(
            fakeStore({ 'httpForge.selectedEnvironment': 'dev' }),
            fakeStore({ 'httpForge.selectedEnvironment': 'sit' })
        );

        expect(svc.getSelectedEnvironment()).toBe('sit');
    });

    it('falls back to the workspace store, then the in-memory default', () => {
        expect(createService(fakeStore({ 'httpForge.selectedEnvironment': 'prod' })).getSelectedEnvironment())
            .toBe('prod');
        expect(createService().getSelectedEnvironment()).toBe('dev');
    });

    it('writes the selection to both stores', async () => {
        const workspaceStore = fakeStore();
        const projectStore = fakeStore();
        const svc = createService(workspaceStore, projectStore);

        await svc.setSelectedEnvironment('sit');

        expect(workspaceStore.data.get('httpForge.selectedEnvironment')).toBe('sit');
        expect(projectStore.data.get('httpForge.selectedEnvironment')).toBe('sit');
    });

    it('seeds the project store from the legacy workspace selection', async () => {
        const projectStore = fakeStore();
        createService(fakeStore({ 'httpForge.selectedEnvironment': 'sit' }), projectStore);
        await Promise.resolve();
        await Promise.resolve();

        expect(projectStore.data.get('httpForge.selectedEnvironment')).toBe('sit');
    });

    it('wires the project store into the Node container', () => {
        const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'hf-project-state-'));
        workspaces.push(workspace);
        const statePath = getProjectStatePath(workspace);
        fs.mkdirSync(path.dirname(statePath), { recursive: true });
        fs.writeFileSync(statePath, JSON.stringify({ 'httpForge.selectedEnvironment': 'sit' }));

        const container = createNodeContainer(workspace);
        try {
            expect(container.environmentConfig.getSelectedEnvironment()).toBe('sit');
        } finally {
            container.dispose();
        }
    });
});
