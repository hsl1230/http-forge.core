/**
 * Traverses a suite node graph (control flow).
 *
 * Single Responsibility: node dispatch and loop/branch semantics. Request and
 * script execution are delegated to their runners.
 */
import * as fs from 'fs';
import * as path from 'path';
import { evaluateExpression } from '../utils/expression-evaluator';
import { loadSuiteFromFile } from '../infrastructure/test-suite/hook-discovery';
import { materializeEmbeddedRequests, materializeExternalContent } from '../infrastructure/test-suite/external-content';
import { resolveSuiteRef } from '../infrastructure/test-suite/suite-ref';
import { migrateLegacyNodeScripts } from '../infrastructure/test-suite/legacy-node-scripts';
import { toResponseContext } from './suite-node-context';
import {
  isRequestNode,
  requestNodeName,
  resolveChildren,
  toFlatRequestRef,
} from './suite-node-utils';
import type { SuiteRequestRunner } from './suite-request-runner';
import type { SuiteRunState } from './suite-run-state';
import type { SuiteScriptRunner } from './suite-script-runner';

export type NodeExecutionOutcome = {
  /** `undefined` = continue, `null` = stop the run, string = pm.setNextRequest target. */
  jumpTo?: string | null;
};

export interface SuiteFlowRunnerDeps {
  abortSignal: AbortSignal;
  suiteDir?: string;
  suitesDir?: string;
  maxNodeLoopIterations: number;
  state: SuiteRunState;
  scriptRunner: SuiteScriptRunner;
  requestRunner: SuiteRequestRunner;
  createExpressionContext: (node: any, iter: number) => Record<string, unknown>;
  evaluateCondition: (expression: unknown, node: any, iter: number) => boolean;
  safeNodeName: (node: any) => string;
  /**
   * Composite-run error isolation. Return true to continue after a failed
   * block, false to rethrow.
   */
  onBlockError?: (info: { blockName: string; error: Error }) => boolean;
}

export class SuiteFlowRunner {
  constructor(private readonly deps: SuiteFlowRunnerDeps) {}

  async executeNodes(iter: number, nodes: any[], blockLabel?: string): Promise<NodeExecutionOutcome> {
    for (let index = 0; index < nodes.length; index++) {
      if (this.deps.abortSignal.aborted) break;
      const outcome = await this.executeNode(iter, nodes[index], blockLabel);
      if (outcome.jumpTo !== undefined) {
        if (outcome.jumpTo === null) return { jumpTo: null };
        const targetIndex = nodes.findIndex((candidate) => requestNodeName(candidate) === outcome.jumpTo);
        if (targetIndex === -1) return { jumpTo: outcome.jumpTo };
        index = targetIndex - 1;
      }
    }
    return {};
  }

  async executeNode(iter: number, node: any, blockLabel?: string): Promise<NodeExecutionOutcome> {
    const d = this.deps;
    if (!node || typeof node !== 'object') return {};
    if (node.enabled === false) return {};
    if (!d.evaluateCondition(node.condition, node, iter)) return {};

    if (isRequestNode(node)) {
      const req = toFlatRequestRef(node);
      const jumpTo = req ? await d.requestRunner.execute(iter, req, blockLabel) : undefined;
      return { jumpTo };
    }

    const type = typeof node.type === 'string' ? node.type.toLowerCase() : '';
    const thenNodes = resolveChildren(node, ['then', 'nodes', 'body']);

    if (type === 'block') {
      let blockNodes = thenNodes;
      if (node.storage !== 'inline' && node.blockRef && d.suiteDir) {
        try {
          const ref = String(node.blockRef).replace(/\\/g, '/').replace(/^\.\//, '');
          const blockRef = ref.startsWith('blocks/')
            ? (ref.endsWith('.block.json') ? ref : `${ref}.block.json`)
            : `blocks/${ref.replace(/\.block\.json$/, '')}.block.json`;
          const blockPath = path.join(d.suiteDir, blockRef);
          if (fs.existsSync(blockPath)) {
            const blockData = JSON.parse(fs.readFileSync(blockPath, 'utf-8'));
            blockNodes = migrateLegacyNodeScripts(blockData.nodes);
          }
        } catch {
          // Fall through — execute with in-memory nodes
        }
      }
      const nextBlockLabel = typeof node.name === 'string' ? node.name.trim() : '';
      const accumulatedBlockLabel = nextBlockLabel
        ? (blockLabel ? `${blockLabel}/${nextBlockLabel}` : nextBlockLabel)
        : blockLabel;
      try {
        return await this.executeNodes(iter, blockNodes, accumulatedBlockLabel);
      } catch (error) {
        const normalized = error instanceof Error ? error : new Error(String(error));
        if (node.continueOnError === true && d.onBlockError) {
          const shouldContinue = d.onBlockError({
            blockName: accumulatedBlockLabel || d.safeNodeName(node),
            error: normalized,
          });
          if (shouldContinue) return {};
        }
        throw normalized;
      }
    }

    if (type === 'suite') {
      const ref = String(node.suiteRef ?? '').trim();
      const suitesRoot = d.suitesDir || (d.suiteDir ? path.dirname(d.suiteDir) : '');
      const resolved = resolveSuiteRef(suitesRoot, ref);
      if (!resolved) {
        // Plan validation should have caught this before execution.
        throw new Error(`Suite reference not found: "${ref}"`);
      }

      const data = loadSuiteFromFile(resolved.filePath);
      const suiteName = typeof data?.name === 'string' ? data.name : '';
      const suiteNodes = materializeEmbeddedRequests(
        materializeExternalContent(Array.isArray(data?.nodes) ? data.nodes : [], resolved.dir, data?.scripts),
        resolved.dir
      );

      // §3.5: composite plans reset pm.variables/pm.cookies between suites and
      // hooks. Hand-authored suite nodes keep the shared scope (§5.3).
      if (node.isolate === true) {
        await d.scriptRunner.run(
          ['pm.variables.clear();', 'pm.cookies.clear();'],
          node,
          iter,
          'pre'
        );
      }

      const nodeLabel = String(node.name ?? '').trim() || suiteName;
      const accumulatedBlockLabel = nodeLabel
        ? (blockLabel ? `${blockLabel}/${nodeLabel}` : nodeLabel)
        : blockLabel;

      try {
        return await this.executeNodes(iter, suiteNodes, accumulatedBlockLabel);
      } catch (error) {
        const normalized = error instanceof Error ? error : new Error(String(error));
        if (node.continueOnError === true && d.onBlockError) {
          const shouldContinue = d.onBlockError({
            blockName: accumulatedBlockLabel || d.safeNodeName(node),
            error: normalized,
          });
          if (shouldContinue) return {};
        }
        throw normalized;
      }
    }

    if (type === 'script') {
      const source = d.scriptRunner.resolveNodeScriptSource(node);
      const phase = node.phase === 'post' ? 'post' : 'pre';
      const options = phase === 'post' && d.state.lastResult
        ? { response: toResponseContext(d.state.lastResult), request: d.state.lastResult.executedRequest as any }
        : undefined;
      const result = await d.scriptRunner.run(source, node, iter, phase, options);
      if (phase === 'pre' && result?.modifiedRequest) {
        d.state.pendingRequestOverrides = result.modifiedRequest;
      }
      return { jumpTo: result.nextRequest };
    }

    if (type === 'if') {
      const ifExpr = typeof node.if === 'string' ? node.if : node.condition;
      if (d.evaluateCondition(ifExpr, node, iter)) {
        return this.executeNodes(iter, thenNodes, blockLabel);
      }
      if (Array.isArray(node.elseif)) {
        for (const branch of node.elseif) {
          if (d.evaluateCondition(branch?.condition, branch, iter)) {
            return this.executeNodes(iter, resolveChildren(branch, ['then', 'nodes', 'body']), blockLabel);
          }
        }
      }
      return this.executeNodes(iter, resolveChildren(node, ['else', 'elseNodes']), blockLabel);
    }

    if (type === 'switch') {
      const switchValue = evaluateExpression(String(node.expression ?? ''), d.createExpressionContext(node, iter));
      if (Array.isArray(node.cases)) {
        for (const caseNode of node.cases) {
          const caseMatches = Object.prototype.hasOwnProperty.call(caseNode ?? {}, 'equals')
            ? caseNode.equals === switchValue
            : d.evaluateCondition(caseNode?.condition, caseNode, iter);
          if (caseMatches) {
            return this.executeNodes(iter, resolveChildren(caseNode, ['then', 'nodes', 'body']), blockLabel);
          }
        }
      }
      return this.executeNodes(iter, resolveChildren(node, ['default', 'defaultNodes']), blockLabel);
    }

    if (type === 'while') {
      const loopCondition = typeof node.while === 'string' ? node.while : node.condition;
      const maxIterations = Math.max(1, Math.min(10_000, Number(node.maxIterations ?? d.maxNodeLoopIterations)));
      let count = 0;
      while (d.evaluateCondition(loopCondition, node, iter)) {
        count += 1;
        if (count > maxIterations) {
          throw new Error(`Suite while loop exceeded maxIterations (${maxIterations}) on node "${d.safeNodeName(node)}"`);
        }
        const outcome = await this.executeNodes(iter, thenNodes, blockLabel);
        if (outcome.jumpTo !== undefined) return outcome;
        if (d.abortSignal.aborted) break;
      }
      return {};
    }

    if (type === 'for') {
      const maxIterations = Math.max(1, Math.min(10_000, Number(node.maxIterations ?? d.maxNodeLoopIterations)));
      const initScript = d.scriptRunner.normalizeScript(node.init);
      const updateScript = d.scriptRunner.normalizeScript(node.update);
      const conditionExpr = typeof (node as any).loopCondition === 'string' && (node as any).loopCondition.trim()
        ? (node as any).loopCondition
        : typeof node.condition === 'string' && node.condition.trim()
          ? node.condition
          : 'true';

      if (initScript) await d.scriptRunner.run(initScript, node, iter, 'pre');

      let count = 0;
      while (d.evaluateCondition(conditionExpr, node, iter)) {
        count += 1;
        if (count > maxIterations) {
          throw new Error(`Suite for loop exceeded maxIterations (${maxIterations}) on node "${d.safeNodeName(node)}"`);
        }
        const outcome = await this.executeNodes(iter, thenNodes, blockLabel);
        if (outcome.jumpTo !== undefined) return outcome;
        if (d.abortSignal.aborted) break;
        if (updateScript) await d.scriptRunner.run(updateScript, node, iter, 'post');
      }
      return {};
    }

    if (thenNodes.length > 0) return this.executeNodes(iter, thenNodes, blockLabel);
    return {};
  }
}
