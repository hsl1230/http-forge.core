/** Approval-bound assertion repair application and safe-scope verification. */

import { AssertionProposalValidator } from '../../infrastructure/ai/proposals/validators';
import type { AssertionRepairVerification } from '../mcp-run-store';
import { GENERIC_TOOL_NAMES } from '../mcp-tool-names';
import { createMcpResultEnvelope } from '../mcp-result-envelope';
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
    if (!runStore.claimAssertionRepairProposal(proposalId)) {
      throw badRequest('Assertion repair proposal is already being applied or has already been applied');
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
        verification = {
          status: allPassed ? 'verified' : result.allPassed === false ? 'unresolved' : 'inconclusive',
          environment,
          ...(responseStatus !== undefined ? { responseStatus } : {}),
          ...(typeof result.allPassed === 'boolean' ? { allPassed: result.allPassed } : {}),
          ...(!allPassed ? { reason: 'The safe-method verification run did not pass all assertions.' } : {}),
        };
      } catch {
        verification = {
          status: 'inconclusive',
          environment,
          reason: 'The repair was applied, but the verification request could not be completed.',
        };
      }
      runStore.updateAssertionRepairVerification(proposalId, verification);
    }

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
