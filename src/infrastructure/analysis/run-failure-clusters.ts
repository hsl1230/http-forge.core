/** Groups deterministic failure classifications without inferring cross-cause causality. */

import type { RunFailureClassification } from './run-diagnostics';

export interface RunFailureCluster {
  category: RunFailureClassification['category'];
  confidence: RunFailureClassification['confidence'];
  reasonCode: string;
  failureCount: number;
  affectedRequests: Array<{
    requestId: string;
    requestName: string;
    iteration: number;
    evidenceIds: string[];
  }>;
  evidenceIds: string[];
  nextAction: string;
}

const NEXT_ACTION: Record<RunFailureClassification['category'], string> = {
  environment: 'Check environment selection and resolve the referenced request variables.',
  transport: 'Check the target host, port, TLS configuration, and network reachability.',
  auth: 'Check the credential source, token scope, and authorization policy.',
  contract: 'Compare the response with the API contract and update the request or contract as appropriate.',
  assertion: 'Inspect the failed test expectations against the intended API behavior.',
  server: 'Inspect the service logs and server-side error path for this response.',
  transient: 'Retry with backoff and check service or gateway availability.',
  unknown: 'Inspect the referenced failure fields and gather more evidence before changing the request.',
};

export function getRunFailureNextAction(category: RunFailureClassification['category']): string {
  return NEXT_ACTION[category];
}

function confidenceRank(confidence: RunFailureClassification['confidence']): number {
  return confidence === 'high' ? 3 : confidence === 'medium' ? 2 : 1;
}

function boundedText(value: string, limit: number): string {
  return value.length <= limit ? value : `${value.slice(0, limit - 1)}…`;
}

/** Group matching category/reason signals and link each occurrence to evidence. */
export function buildRunFailureClusters(
  classifications: readonly RunFailureClassification[],
  evidenceIdByRequest: ReadonlyMap<string, string>,
): RunFailureCluster[] {
  const groups = new Map<string, RunFailureClassification[]>();
  for (const classification of classifications) {
    const key = `${classification.category}\u0000${classification.reasonCode}`;
    const group = groups.get(key) ?? [];
    group.push(classification);
    groups.set(key, group);
  }

  return [...groups.values()]
    .map((members) => {
      const first = members[0];
      const affectedRequests = members.map((member) => ({
        requestId: boundedText(member.requestId, 128),
        requestName: boundedText(member.requestName, 160),
        iteration: member.iteration,
        evidenceIds: [evidenceIdByRequest.get(`${member.requestId}\u0000${member.iteration}`)]
          .filter((id): id is string => Boolean(id)),
      }));
      const evidenceIds = [...new Set(affectedRequests.flatMap((request) => request.evidenceIds))];
      const confidence = members.reduce((lowest, member) =>
        confidenceRank(member.confidence) < confidenceRank(lowest) ? member.confidence : lowest,
      first.confidence);
      return {
        category: first.category,
        confidence,
        reasonCode: first.reasonCode,
        failureCount: members.length,
        affectedRequests,
        evidenceIds,
        nextAction: getRunFailureNextAction(first.category),
      };
    })
    .sort((left, right) =>
      right.failureCount - left.failureCount
      || left.category.localeCompare(right.category)
      || left.reasonCode.localeCompare(right.reasonCode),
    );
}
