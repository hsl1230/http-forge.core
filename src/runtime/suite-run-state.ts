/**
 * Mutable state shared across a suite run's flow nodes.
 * Holds variables, the last execution result, and any request mutations
 * captured from a preceding pre-script node.
 */
import type { ExecutionResult } from '../types/types';

export class SuiteRunState {
  vars: Record<string, unknown>;
  lastResult?: ExecutionResult;
  pendingRequestOverrides?: any;
  /** Collection of the most recently executed request (for script-node collection scope). */
  lastCollectionId?: string;

  constructor(initialVars: Record<string, unknown> = {}) {
    this.vars = { ...initialVars };
    this.lastResult = undefined;
    this.pendingRequestOverrides = undefined;
    this.lastCollectionId = undefined;
  }
}
