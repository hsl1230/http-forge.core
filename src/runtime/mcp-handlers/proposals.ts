/** C-04 shared proposal lifecycle handlers. */

import { GENERIC_TOOL_NAMES } from '../mcp-tool-schemas';
import { createMcpResultEnvelope } from '../mcp-result-envelope';
import { badRequest } from './helpers';
import type { McpToolHandler } from './types';

export const proposalHandlers: McpToolHandler[] = [
  {
    toolNames: [GENERIC_TOOL_NAMES.listProposals],
    handle({ args, services }) {
      const registry = services.proposalRegistry;
      if (!registry) return { proposals: [] };
      const proposals = registry.list({
        ...(typeof args.kind === 'string' ? { kind: args.kind as never } : {}),
        ...(typeof args.state === 'string' ? { state: args.state as never } : {}),
      }).map((p) => ({
        id: p.id,
        kind: p.kind,
        state: p.state,
        proposalHash: p.proposalHash,
        target: p.target,
        preview: p.preview,
        ...(p.diff ? { diff: p.diff } : {}),
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        ...(p.rejectionReason ? { rejectionReason: p.rejectionReason } : {}),
      }));
      return { proposals };
    },
  },
  {
    toolNames: [GENERIC_TOOL_NAMES.getProposal],
    handle({ args, services }) {
      const id = typeof args.proposalId === 'string' ? args.proposalId.trim() : '';
      if (!id) throw badRequest('"proposalId" is required');
      const proposal = services.proposalRegistry?.get(id);
      if (!proposal) throw new Error(`Proposal "${id}" not found.`);
      return createMcpResultEnvelope({
        summary: `Proposal ${proposal.id} (${proposal.kind}) is ${proposal.state}.`,
        data: proposal,
        warnings: proposal.state === 'rejected'
          ? [proposal.rejectionReason ?? 'Proposal was rejected.']
          : [],
        nextActions: proposal.state === 'pending'
          ? [{ tool: 'reject_proposal', args: { proposalId: proposal.id }, why: 'Reject this proposal explicitly if it should not be applied.' }]
          : [],
      });
    },
  },
  {
    toolNames: [GENERIC_TOOL_NAMES.rejectProposal],
    async handle({ args, services }) {
      const id = typeof args.proposalId === 'string' ? args.proposalId.trim() : '';
      if (!id) throw badRequest('"proposalId" is required');
      const reason = typeof args.reason === 'string' ? args.reason.slice(0, 300) : undefined;
      const rejected = services.proposalRegistry?.reject(id, reason);
      if (!rejected) throw new Error(`Proposal "${id}" was not found or is not pending.`);
      await services.mcpMutationAuditLog?.append({
        type: 'apply_rejected',
        tool: 'reject_proposal',
        target: id,
        reason: 'proposal-rejected',
        summary: reason,
        source: services.auditSource ?? 'mcp',
      });
      return {
        rejected: true,
        proposalId: id,
        state: rejected.state,
        ...(reason ? { reason } : {}),
      };
    },
  },
];
