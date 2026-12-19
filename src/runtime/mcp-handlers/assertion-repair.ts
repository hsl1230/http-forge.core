/** Approval-bound assertion repair application and safe-scope verification. */

import { AssertionProposalValidator } from '../../infrastructure/ai/proposals/validators';
import type { AssertionRepairVerification } from '../mcp-run-store';
import { GENERIC_TOOL_NAMES } from '../mcp-tool-names';
import { createMcpResultEnvelope } from '../mcp-result-envelope';
import { recordAiLoopMetric } from '../../infrastructure/metrics/ai-loop-metrics';
import { badRequest, resolveCollectionByLabel, resolveRequestByLabel } from './helpers';
import type { McpToolHandler } from './types';

const VERIFIABLE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export const assertionRepairHandlers: McpToolHandler[] = [{
  toolNames: [GENERIC_TOOL_NAMES.applyAssertionRepair],
  async handle({ args, services, collections, runStore, callbacks }) {
    if (args.approved !== true) {
      throw badRequest('"approved": true is required after explicit user approval of this exact preview');
    }
    const proposalId = typeof args.proposalId === 'string' ? args.proposalId : '';
    const proposalHash = typeof args.proposalHash === 'string' ? args.proposalHash : '';
    if (!proposalId || !proposalHash) throw badRequest('"proposalId" and "proposalHash" are required');

    const proposal = runStore.getAssertionRepairProposal(proposalId);
    if (!proposal) throw badRequest('Assertion repair proposal was not found or has expired; preview the repair again');
    if (proposal.status !== 'pending') throw badRequest('Assertion repair proposal is already being applied or has already been applied');
    if (proposal.proposalHash !== proposalHash) throw badRequest('Proposal hash does not match the preview; preview the repair again');

    const collection = resolveCollectionByLabel(args.collection, collections);
    const request = resolveRequestByLabel(args.request, collection);
    if (collection.id !== proposal.collectionId || request.id !== proposal.requestId) {
      throw badRequest('Proposal target does not match the requested collection and request');
    }
    const currentScript = services.collection.getRequestScript(collection.id, request.id, 'post-response') ?? '';
    if (runStore.hashScript(currentScript) !== proposal.baseScriptHash) {
      throw badRequest('The post-response script changed after preview; create a new repair proposal');
    }

    const validation = await new AssertionProposalValidator().validate(proposal.proposedScript);
    if (!validation.valid) {
      throw badRequest(`The proposed assertion script is no longer valid: ${validation.fatal.join('; ')}`);
    }
    if (!services.assertionRepairApproval) {
      throw badRequest('This MCP host has no trusted approval prompt; apply the repair from an interactive HTTP Forge host');
    }
    const approvedByHost = await services.assertionRepairApproval({
      proposalId,
      proposalHash,
      collection: collection.name,
      request: request.name,
      method: request.method,
      ...(typeof args.environment === 'string' && args.environment.trim()
        ? { environment: args.environment.trim() }
        : {}),
      baseScript: currentScript,
      proposedScript: typeof validation.normalized === 'string' ? validation.normalized : proposal.proposedScript,
    });
    if (!approvedByHost) {
      await services.assertionRepairAuditLog?.append({
        type: 'apply_rejected', proposalId, proposalHash,
        collectionId: collection.id, requestId: request.id,
        source: services.auditSource ?? 'mcp',
        ...(proposal.runId ? { sourceRunId: proposal.runId } : {}),
      });
      await recordAiLoopMetric(services.workspaceFolder, 'proposal_rejected');
      services.proposalRegistry?.reject(proposalId, 'Host approval was not granted.');
      throw badRequest('Assertion repair was not approved in the host prompt');
    }
    if (!runStore.claimAssertionRepairProposal(proposalId)) {
      throw badRequest('Assertion repair proposal is already being applied or has already been applied');
    }

    try {
      await services.assertionRepairAuditLog?.append({
        type: 'apply_authorized', proposalId, proposalHash,
        collectionId: collection.id, requestId: request.id,
        source: services.auditSource ?? 'mcp',
        ...(proposal.runId ? { sourceRunId: proposal.runId } : {}),
      });
    } catch (error) {
      runStore.releaseAssertionRepairProposal(proposalId);
      throw error;
    }

    let saved: boolean;
    try {
      saved = await services.collection.setRequestScript(
        collection.id,
        request.id,
        'post-response',
        typeof validation.normalized === 'string' ? validation.normalized : proposal.proposedScript,
      );
    } catch (error) {
      runStore.releaseAssertionRepairProposal(proposalId);
      throw error;
    }
    if (!saved) {
      runStore.releaseAssertionRepairProposal(proposalId);
      throw new Error('The assertion repair script could not be saved');
    }

    const method = request.method.toUpperCase();
    const environment = typeof args.environment === 'string' ? args.environment.trim() : '';
    let verification: AssertionRepairVerification = {
      status: 'inconclusive' as const,
      ...(environment ? { environment } : {}),
      reason: 'Verification was not run because an explicit environment was not supplied or the method is not safe for automatic verification.',
      ...(proposal.beforeEvidence ? { before: proposal.beforeEvidence } : {}),
      recordedAt: Date.now(),
    };
    runStore.markAssertionRepairApplied(proposalId, verification);

    if (VERIFIABLE_METHODS.has(method) && environment) {
      try {
        const result = await callbacks.runRequest(
          collection,
          request.id,
          { environment, include: ['tests'] },
        ) as Record<string, unknown>;
        const allPassed = result.allPassed === true;
        const responseStatus = typeof result.status === 'number' ? result.status : undefined;
        const afterAssertions = Array.isArray(result.assertions)
          ? result.assertions.flatMap((entry) => {
              if (!entry || typeof entry !== 'object') return [];
              const assertion = entry as Record<string, unknown>;
              if (typeof assertion.name !== 'string' || typeof assertion.passed !== 'boolean') return [];
              return [{
                name: assertion.name.slice(0, 160),
                passed: assertion.passed,
                ...(typeof assertion.status === 'string' ? { status: assertion.status } : {}),
              }];
            }).slice(0, 30)
          : [];
        verification = {
          status: allPassed ? 'verified' : result.allPassed === false ? 'unresolved' : 'inconclusive',
          environment,
          ...(responseStatus !== undefined ? { responseStatus } : {}),
          ...(typeof result.allPassed === 'boolean' ? { allPassed: result.allPassed } : {}),
          ...(!allPassed ? { reason: 'The safe-method verification run did not pass all assertions.' } : {}),
          ...(proposal.beforeEvidence ? { before: proposal.beforeEvidence } : {}),
          after: {
            ...(responseStatus !== undefined ? { status: responseStatus } : {}),
            ...(typeof result.allPassed === 'boolean' ? { allPassed: result.allPassed } : {}),
            assertions: afterAssertions,
          },
          recordedAt: Date.now(),
        };
      } catch {
        verification = {
          status: 'inconclusive',
          environment,
          reason: 'The repair was applied, but the verification request could not be completed.',
          ...(proposal.beforeEvidence ? { before: proposal.beforeEvidence } : {}),
          recordedAt: Date.now(),
        };
      }
      runStore.updateAssertionRepairVerification(proposalId, verification);
    }

    await services.assertionRepairAuditLog?.append({
      type: 'apply_completed', proposalId, proposalHash,
      collectionId: collection.id, requestId: request.id,
      source: services.auditSource ?? 'mcp',
      ...(proposal.runId ? { sourceRunId: proposal.runId } : {}),
      verificationStatus: verification.status,
    });
    await recordAiLoopMetric(services.workspaceFolder, 'proposal_applied');
    services.proposalRegistry?.markApplied(proposalId);
    await recordAiLoopMetric(services.workspaceFolder,
      verification.status === 'verified' ? 'verification_verified'
        : verification.status === 'unresolved' ? 'verification_failed'
          : 'verification_inconclusive');

    return createMcpResultEnvelope({
      summary: `Assertion repair applied; verification is ${verification.status}.`,
      data: {
        proposalId,
        proposalHash,
        collection: collection.name,
        request: request.name,
        phase: 'post-response',
        verification,
      },
      warnings: verification.status === 'verified' ? [] : [verification.reason ?? 'Verification is inconclusive.'],
      nextActions: [],
    });
  },
}];
