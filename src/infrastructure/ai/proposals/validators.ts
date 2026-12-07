/**
 * Deterministic validators for AI artifact proposals.
 *
 * Validators never call a model and never persist anything. They reject
 * malformed artifacts before a human sees an apply button, and downgrade
 * uncertain evidence (for example a failing generated assertion) to warnings.
 */

import * as vm from 'node:vm';
import { looksLikeSecret } from '../../../utils/env-hints';
import type {
  AiAssertionRunResult,
  AiArtifactKind,
  AiValidationContext,
  AiValidationResult,
  AiValidator,
} from './types';

const HTTP_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS', 'TRACE']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function result(
  fatal: string[] = [],
  warnings: string[] = [],
  normalized?: unknown,
): AiValidationResult {
  return {
    valid: fatal.length === 0,
    fatal,
    warnings,
    ...(normalized !== undefined ? { normalized } : {}),
  };
}

function parseJsonArtifact(artifact: unknown): { value?: unknown; error?: string } {
  if (typeof artifact !== 'string') return { value: artifact };
  try {
    return { value: JSON.parse(artifact) };
  } catch (error) {
    return { error: `Artifact is not valid JSON: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Syntax-check a script without executing it. */
export function validateJavaScript(script: string, label = 'script'): string[] {
  try {
    new vm.Script(script, { filename: `${label}.js` });
    return [];
  } catch (error) {
    return [`${label}: ${error instanceof Error ? error.message : String(error)}`];
  }
}

function validateExpression(expression: string, label: string): string[] {
  if (!expression.trim()) return [`${label}: expression is empty`];
  return validateJavaScript(`if (${expression}) {}`, label);
}

function validateStatement(statement: string, label: string): string[] {
  if (!statement.trim()) return [];
  return validateJavaScript(statement, label);
}

function scriptSources(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string');
  return [];
}

// ─── OpenAPI ─────────────────────────────────────────────────────────────────

function resolveJsonPointer(document: unknown, pointer: string): unknown {
  if (pointer === '#') return document;
  if (!pointer.startsWith('#/')) return undefined;
  let current: unknown = document;
  for (const rawPart of pointer.slice(2).split('/')) {
    const part = rawPart.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(current)) {
      current = current[Number(part)];
    } else if (isRecord(current)) {
      current = current[part];
    } else {
      return undefined;
    }
  }
  return current;
}

function collectRefs(value: unknown, refs: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const entry of value) collectRefs(entry, refs);
  } else if (isRecord(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (key === '$ref' && typeof entry === 'string') refs.push(entry);
      else collectRefs(entry, refs);
    }
  }
  return refs;
}

export class OpenApiProposalValidator implements AiValidator<unknown> {
  readonly kind: AiArtifactKind = 'openapi';

  async validate(artifact: unknown): Promise<AiValidationResult> {
    const parsed = parseJsonArtifact(artifact);
    if (parsed.error) return result([parsed.error]);
    const doc = parsed.value;
    if (!isRecord(doc)) return result(['OpenAPI artifact must be a JSON object']);

    const fatal: string[] = [];
    const warnings: string[] = [];

    if (typeof doc.openapi !== 'string' || !/^3\.0\./.test(doc.openapi)) {
      fatal.push(`openapi must be a 3.0.x version string, got "${String(doc.openapi)}"`);
    }
    if (!isRecord(doc.info)) {
      fatal.push('info object is missing');
    } else {
      if (typeof doc.info.title !== 'string' || !doc.info.title.trim()) {
        warnings.push('info.title is missing');
      }
      if (typeof doc.info.version !== 'string' || !doc.info.version.trim()) {
        warnings.push('info.version is missing');
      }
    }

    if (!isRecord(doc.paths)) {
      fatal.push('paths object is missing');
    } else if (Object.keys(doc.paths).length === 0) {
      fatal.push('paths object is empty (no endpoints designed)');
    } else {
      for (const [pathKey, pathItem] of Object.entries(doc.paths)) {
        if (!pathKey.startsWith('/')) {
          fatal.push(`path "${pathKey}" must start with "/"`);
        }
        if (!isRecord(pathItem)) {
          fatal.push(`path "${pathKey}" must be an object`);
          continue;
        }
        for (const [method, operation] of Object.entries(pathItem)) {
          if (!HTTP_METHODS.has(method.toUpperCase())) continue;
          if (!isRecord(operation)) {
            fatal.push(`${method.toUpperCase()} ${pathKey} must be an operation object`);
            continue;
          }
          if (operation.responses !== undefined && !isRecord(operation.responses)) {
            warnings.push(`${method.toUpperCase()} ${pathKey} responses must be an object`);
          }
        }
      }
    }

    for (const ref of collectRefs(doc)) {
      if (ref.startsWith('#/')) {
        if (resolveJsonPointer(doc, ref) === undefined) {
          fatal.push(`unresolved local $ref "${ref}"`);
        }
      } else {
        warnings.push(`external $ref "${ref}" was not resolved during validation`);
      }
    }

    return result(fatal, warnings, doc);
  }
}

// ─── Test suite ─────────────────────────────────────────────────────────────

const SUITE_NODE_TYPES = new Set(['request', 'block', 'if', 'switch', 'for', 'while', 'script']);

function walkSuiteNodes(
  nodes: unknown,
  context: AiValidationContext,
  knownRequestIds: Set<string>,
  fatal: string[],
  warnings: string[],
  path = 'nodes',
): void {
  if (!Array.isArray(nodes)) {
    fatal.push(`${path} must be an array`);
    return;
  }

  nodes.forEach((rawNode, index) => {
    const nodePath = `${path}[${index}]`;
    if (!isRecord(rawNode)) {
      fatal.push(`${nodePath} must be an object`);
      return;
    }
    const type = rawNode.type;
    if (typeof type !== 'string' || !SUITE_NODE_TYPES.has(type)) {
      fatal.push(`${nodePath} has unknown type "${String(type)}"`);
      return;
    }

    if (typeof rawNode.condition === 'string' && rawNode.condition.trim()) {
      fatal.push(...validateExpression(rawNode.condition, `${nodePath}.condition`));
    }

    if (type === 'request') {
      const request = rawNode.request;
      if (!isRecord(request)) {
        fatal.push(`${nodePath}.request must be an object`);
      } else if (typeof request.requestId !== 'string' || !request.requestId.trim()) {
        fatal.push(`${nodePath}.request.requestId is required`);
      } else if (knownRequestIds.size > 0 && !knownRequestIds.has(request.requestId)) {
        const message = `${nodePath} references unknown request id "${request.requestId}"`;
        if (context.allowUnknownRequestIds) warnings.push(message);
        else fatal.push(message);
      }
    } else if (type === 'script') {
      for (const source of scriptSources(rawNode.script)) {
        fatal.push(...validateJavaScript(source, `${nodePath}.script`));
      }
    } else if (type === 'block') {
      walkSuiteNodes(rawNode.nodes, context, knownRequestIds, fatal, warnings, `${nodePath}.nodes`);
    } else if (type === 'if') {
      if (typeof rawNode.if !== 'string') fatal.push(`${nodePath}.if is required`);
      else fatal.push(...validateExpression(rawNode.if, `${nodePath}.if`));
      walkSuiteNodes(rawNode.then, context, knownRequestIds, fatal, warnings, `${nodePath}.then`);
      if (rawNode.else !== undefined) {
        walkSuiteNodes(rawNode.else, context, knownRequestIds, fatal, warnings, `${nodePath}.else`);
      }
      if (Array.isArray(rawNode.elseif)) {
        rawNode.elseif.forEach((branch, branchIndex) => {
          if (!isRecord(branch)) {
            fatal.push(`${nodePath}.elseif[${branchIndex}] must be an object`);
            return;
          }
          if (typeof branch.condition !== 'string') {
            fatal.push(`${nodePath}.elseif[${branchIndex}].condition is required`);
          } else {
            fatal.push(...validateExpression(branch.condition, `${nodePath}.elseif[${branchIndex}].condition`));
          }
          walkSuiteNodes(branch.nodes, context, knownRequestIds, fatal, warnings, `${nodePath}.elseif[${branchIndex}].nodes`);
        });
      }
    } else if (type === 'while') {
      if (typeof rawNode.while !== 'string') fatal.push(`${nodePath}.while is required`);
      else fatal.push(...validateExpression(rawNode.while, `${nodePath}.while`));
      walkSuiteNodes(rawNode.nodes, context, knownRequestIds, fatal, warnings, `${nodePath}.nodes`);
    } else if (type === 'switch') {
      if (typeof rawNode.expression !== 'string') fatal.push(`${nodePath}.expression is required`);
      else fatal.push(...validateExpression(rawNode.expression, `${nodePath}.expression`));
      if (rawNode.cases !== undefined && !Array.isArray(rawNode.cases)) {
        fatal.push(`${nodePath}.cases must be an array`);
      }
      if (Array.isArray(rawNode.cases)) {
        rawNode.cases.forEach((switchCase, caseIndex) => {
          if (!isRecord(switchCase)) {
            fatal.push(`${nodePath}.cases[${caseIndex}] must be an object`);
            return;
          }
          if (typeof switchCase.condition === 'string') {
            fatal.push(...validateExpression(switchCase.condition, `${nodePath}.cases[${caseIndex}].condition`));
          }
          walkSuiteNodes(switchCase.nodes, context, knownRequestIds, fatal, warnings, `${nodePath}.cases[${caseIndex}].nodes`);
        });
      }
      if (rawNode.default !== undefined) {
        walkSuiteNodes(rawNode.default, context, knownRequestIds, fatal, warnings, `${nodePath}.default`);
      }
    } else if (type === 'for') {
      if (typeof rawNode.init === 'string') fatal.push(...validateStatement(rawNode.init, `${nodePath}.init`));
      if (typeof rawNode.loopCondition === 'string') {
        fatal.push(...validateExpression(rawNode.loopCondition, `${nodePath}.loopCondition`));
      }
      if (typeof rawNode.update === 'string') fatal.push(...validateStatement(rawNode.update, `${nodePath}.update`));
      walkSuiteNodes(rawNode.nodes, context, knownRequestIds, fatal, warnings, `${nodePath}.nodes`);
    }
  });
}

export class SuiteProposalValidator implements AiValidator<unknown> {
  readonly kind: AiArtifactKind = 'suite';

  async validate(artifact: unknown, context: AiValidationContext = {}): Promise<AiValidationResult> {
    const parsed = parseJsonArtifact(artifact);
    if (parsed.error) return result([parsed.error]);
    const suite = parsed.value;
    if (!isRecord(suite)) return result(['Suite artifact must be a JSON object']);

    const fatal: string[] = [];
    const warnings: string[] = [];
    if (typeof suite.id !== 'string' || !suite.id.trim()) fatal.push('suite.id is required');
    if (typeof suite.name !== 'string' || !suite.name.trim()) fatal.push('suite.name is required');
    if (!isRecord(suite.config)) fatal.push('suite.config is required');

    const knownRequestIds = new Set(context.knownRequestIds ?? []);
    walkSuiteNodes(suite.nodes, context, knownRequestIds, fatal, warnings);

    return result(fatal, warnings, suite);
  }
}

// ─── Assertions ─────────────────────────────────────────────────────────────

export class AssertionProposalValidator implements AiValidator<unknown> {
  readonly kind: AiArtifactKind = 'assertions';

  async validate(artifact: unknown, context: AiValidationContext = {}): Promise<AiValidationResult> {
    const scripts = scriptSources(artifact);
    if (scripts.length === 0) return result(['Assertion artifact must be a script string or string array']);

    const fatal: string[] = [];
    const warnings: string[] = [];
    scripts.forEach((script, index) => {
      fatal.push(...validateJavaScript(script, `assertions[${index}]`));
    });

    if (context.assertionRunner) {
      for (const [index, script] of scripts.entries()) {
        const run: AiAssertionRunResult = await context.assertionRunner(script, context);
        for (const failure of run.failed) {
          warnings.push(`assertions[${index}] "${failure.name}" failed against the recorded response: ${failure.error}`);
        }
      }
    }

    return result(fatal, warnings, artifact);
  }
}

// ─── Environment ───────────────────────────────────────────────────────────

function environmentEntries(artifact: unknown): Array<{ key: string; value: string }> | null {
  if (Array.isArray(artifact)) {
    const entries: Array<{ key: string; value: string }> = [];
    for (const entry of artifact) {
      if (!isRecord(entry) || typeof entry.key !== 'string') return null;
      entries.push({ key: entry.key, value: String(entry.value ?? '') });
    }
    return entries;
  }
  if (isRecord(artifact)) {
    return Object.entries(artifact).map(([key, value]) => ({ key, value: String(value ?? '') }));
  }
  return null;
}

export class EnvironmentProposalValidator implements AiValidator<unknown> {
  readonly kind: AiArtifactKind = 'environment';

  async validate(artifact: unknown, context: AiValidationContext = {}): Promise<AiValidationResult> {
    const entries = environmentEntries(artifact);
    if (!entries) return result(['Environment artifact must be a key/value object or {key,value} array']);

    const fatal: string[] = [];
    const warnings: string[] = [];
    const normalized: Record<string, string> = {};
    const isLocalFile = Boolean(context.targetPath && /\.local\.[^/]+$/i.test(context.targetPath));
    const sensitiveKey = /(TOKEN|SECRET|PASSWORD|PASS|API[_-]?KEY|CREDENTIAL|PRIVATE)/i;

    for (const { key, value } of entries) {
      const trimmedKey = key.trim();
      if (!trimmedKey) {
        fatal.push('Environment keys must be non-empty');
        continue;
      }
      normalized[trimmedKey] = value;
      if (!/^[A-Z][A-Z0-9_]*$/.test(trimmedKey)) {
        warnings.push(`Environment key "${trimmedKey}" is not UPPER_SNAKE_CASE`);
      }
      if ((sensitiveKey.test(trimmedKey) || looksLikeSecret(value)) && !isLocalFile) {
        fatal.push(`Secret-looking value for "${trimmedKey}" must be stored in a *.local.json file`);
      }
    }

    return result(fatal, warnings, normalized);
  }
}

// ─── Docs ──────────────────────────────────────────────────────────────────

export class DocsProposalValidator implements AiValidator<unknown> {
  readonly kind: AiArtifactKind = 'docs';

  async validate(artifact: unknown): Promise<AiValidationResult> {
    if (typeof artifact !== 'string') return result(['Docs artifact must be a string']);
    if (!artifact.trim()) return result(['Docs artifact is empty']);

    const fatal: string[] = [];
    const warnings: string[] = [];
    if (/\{\{[^}]+\}\}/.test(artifact)) {
      fatal.push('Docs artifact contains unresolved {{variable}} placeholders');
    }
    if (!/(^#\s)|(<h1[\s>])/m.test(artifact)) {
      warnings.push('Docs artifact has no top-level heading');
    }
    return result(fatal, warnings, artifact);
  }
}

// ─── Request ───────────────────────────────────────────────────────────────

export class RequestProposalValidator implements AiValidator<unknown> {
  readonly kind: AiArtifactKind = 'request';

  async validate(artifact: unknown): Promise<AiValidationResult> {
    const parsed = parseJsonArtifact(artifact);
    if (parsed.error) return result([parsed.error]);
    if (!isRecord(parsed.value)) return result(['Request artifact must be a JSON object']);

    const request = parsed.value;
    const fatal: string[] = [];
    const warnings: string[] = [];
    if (typeof request.name !== 'string' || !request.name.trim()) fatal.push('request.name is required');
    if (typeof request.url !== 'string' || !request.url.trim()) fatal.push('request.url is required');
    if (typeof request.method !== 'string' || !HTTP_METHODS.has(request.method.toUpperCase())) {
      fatal.push(`request.method must be one of ${[...HTTP_METHODS].join(', ')}`);
    }
    for (const field of ['headers', 'query'] as const) {
      if (request[field] !== undefined && !Array.isArray(request[field])) {
        fatal.push(`request.${field} must be an array when present`);
      }
    }
    if (request.body !== undefined && !isRecord(request.body)) {
      warnings.push('request.body should be an object when present');
    }

    return result(fatal, warnings, request);
  }
}

/** Default validator registry used by the proposal service. */
export function createDefaultAiValidators(): AiValidator[] {
  return [
    new OpenApiProposalValidator(),
    new SuiteProposalValidator(),
    new AssertionProposalValidator(),
    new EnvironmentProposalValidator(),
    new DocsProposalValidator(),
    new RequestProposalValidator(),
  ];
}
