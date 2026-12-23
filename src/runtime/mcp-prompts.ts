/**
 * MCP Prompts — pre-defined analysis prompts that leverage the calling LLM.
 *
 * When an MCP client (Copilot, Claude Code, etc.) invokes a prompt, the server
 * fetches workspace data, assembles a rich structured message, and returns it
 * to the client. The client feeds this message to its already-connected LLM,
 * which produces AI-quality analysis without any extra configuration.
 *
 * Available prompts:
 *   analyze-test-failure  — diagnose failures from a completed run
 *   suggest-assertions    — write pm.test() scripts for a request
 *   review-collection     — structural review of a collection
 */

import type { ICollectionService } from '../types/collection';
import {
  collectionKnowledgeSource,
  requestKnowledgeSource,
  workspaceKnowledgeSource,
} from '../infrastructure/ai/ai-context';
import type { ReviewReport } from '../infrastructure/review';
import type { TestSuite } from '../infrastructure/test-suite/interfaces';
import { UNTRUSTED_DATA_POLICY, untrustedEvidenceBlock } from '../infrastructure/ai/prompt-boundary';
import { redactSensitiveText } from '../infrastructure/security/sensitive-data-redactor';
import { enumerateFolders, flattenRequests } from './mcp-collection-utils';
import type { McpRunRecord, McpRunStore } from './mcp-run-store';

// ── Prompt definitions (returned by prompts/list) ─────────────────────────────

export interface McpPromptArg {
  name: string;
  description: string;
  required: boolean;
}

export interface McpPromptDef {
  name: string;
  description: string;
  arguments: McpPromptArg[];
}

export const MCP_PROMPTS: McpPromptDef[] = [
  {
    name: 'analyze-test-failure',
    description:
      'Analyze a failed API test run. Returns a structured prompt the LLM uses to ' +
      'diagnose each failure and suggest concrete fixes — no extra AI configuration needed.',
    arguments: [
      {
        name: 'runId',
        description: 'Run ID returned by run_suite, run_collection, or run_folder',
        required: true,
      },
      {
        name: 'request',
        description: 'Filter analysis to a specific request name (omit to analyze all failures)',
        required: false,
      },
    ],
  },
  {
    name: 'suggest-assertions',
    description:
      'Generate pm.test() assertion scripts for a request. The LLM writes Chai-style ' +
      'assertions based on the request definition and optionally an observed response.',
    arguments: [
      { name: 'collection', description: 'Collection name or id', required: true },
      { name: 'request', description: 'Request name or id', required: true },
      {
        name: 'runId',
        description: 'Run ID to use observed response data for more accurate assertions (optional)',
        required: false,
      },
    ],
  },
  {
    name: 'review-collection',
    description:
      'Get an AI review of a collection\'s structure, naming conventions, test coverage ' +
      'gaps, and assertion quality.',
    arguments: [
      { name: 'collection', description: 'Collection name or id', required: true },
    ],
  },
  {
    name: 'diagnose-and-repair',
    description:
      'Diagnose a failed run, propose a repair preview, and explain the approval-gated apply path.',
    arguments: [
      { name: 'runId', description: 'Run ID returned by run_suite, run_collection, or run_folder', required: true },
      { name: 'request', description: 'Optional request filter', required: false },
      { name: 'environment', description: 'Optional environment for safe verification', required: false },
    ],
  },
  {
    name: 'drift-maintenance',
    description:
      'Plan a drift check, inspect affected suites, and produce a reviewable update proposal without auto-applying.',
    arguments: [
      { name: 'projectPath', description: 'Backend project root (optional)', required: false },
    ],
  },
  {
    name: 'assertion-quality',
    description:
      'Review assertion suggestions against a quality rubric and flag weak/tautological tests.',
    arguments: [
      { name: 'collection', description: 'Collection name or id', required: true },
      { name: 'request', description: 'Request name or id', required: true },
      { name: 'runId', description: 'Optional run ID for observed response evidence', required: false },
    ],
  },
  {
    name: 'run-review',
    description:
      'Review a completed run for failures, coverage gaps, and concrete follow-up actions.',
    arguments: [
      { name: 'runId', description: 'Run ID returned by run_suite, run_collection, or run_folder', required: true },
    ],
  },
];

// ── Internal helpers ──────────────────────────────────────────────────────────

interface PromptMessage {
  role: 'user' | 'assistant';
  content: { type: 'text'; text: string };
}

export interface PromptResult {
  description: string;
  messages: PromptMessage[];
}

function truncate(text: string, maxLen = 2000): string {
  if (!text || text.length <= maxLen) return text;
  return text.slice(0, maxLen) + `\n… (truncated, ${text.length - maxLen} chars omitted)`;
}

function resolveCollectionByLabel(label: string, collectionService: ICollectionService) {
  const collections = collectionService.getAllCollections();
  const q = label.toLowerCase();
  const col =
    collections.find((c) => c.id === label || c.name === label) ??
    collections.find((c) => c.name.toLowerCase() === q) ??
    collections.find((c) => c.name.toLowerCase().includes(q));
  if (!col) {
    const names = collections.map((c) => `"${c.name}"`).join(', ');
    throw new Error(`Collection "${label}" not found. Available: ${names || '(none)'}`);
  }
  return col;
}

// ── Prompt builders ───────────────────────────────────────────────────────────

function buildAnalyzeTestFailurePrompt(
  args: Record<string, string>,
  runStore: McpRunStore,
  workspaceFolder?: string
): PromptResult {
  const runId = args.runId;
  const requestFilter = args.request?.toLowerCase();

  const rec = runStore.get(runId);
  if (!rec) {
    throw new Error(
      `Run "${runId}" not found. It may have expired or never existed. ` +
      `Use get_run_status to see recent runs.`
    );
  }
  if (rec.status === 'running') {
    throw new Error(`Run "${runId}" is still in progress. Wait for it to complete before analyzing.`);
  }

  const allResults = (rec.allResults as Array<Record<string, unknown>>) ?? [];
  const failures = allResults.filter((r) => {
    if (requestFilter && typeof r.name === 'string' && !r.name.toLowerCase().includes(requestFilter)) {
      return false;
    }
    return r.passed === false || (Array.isArray(r.assertions) && r.assertions.some((a: any) => !a.passed));
  });

  const summary = rec.summary;
  const failedCount = failures.length;
  const knowledge = workspaceKnowledgeSource(workspaceFolder).snapshot().body;
  const summaryLines = [
    `## Run Summary`,
    `- Suite: ${rec.suiteName || '(unnamed)'}`,
    `- Status: ${rec.status}`,
    `- Total: ${summary.total} | Passed: ${summary.passed} | Warned: ${summary.warned ?? 0} | Failed: ${summary.failed}`,
    ...(rec.error ? [`- Run error: ${rec.error}`] : []),
  ];
  const failureLines: string[] = [];

  if (failedCount === 0) {
    let line = `(No failures found`;
    if (requestFilter) line += ` matching "${args.request}"`;
    line += `. The run may have passed entirely or the filter matched nothing.)`;
    failureLines.push(line);
  } else {
    for (const r of failures.slice(0, 20)) {
      const name = String(r.name ?? '(unknown)');
      const method = String(r.method ?? '');
      const url = String(r.url ?? '');
      const status = r.responseStatus ?? r.status ?? '?';
      const error = r.error as string | undefined;
      const assertions =
        (r.assertions as Array<{ name: string; passed: boolean; message?: string }> | undefined) ?? [];
      const failedAssertions = assertions.filter((a) => !a.passed);
      // failedTests is the field name in direct-execution failedResults
      const failedTests =
        (r.failedTests as Array<{ name: string; message?: string }> | undefined) ?? failedAssertions;
      const responseBody =
        typeof r.body === 'string'
          ? truncate(redactSensitiveText(r.body), 600)
          : r.body ? truncate(redactSensitiveText(JSON.stringify(r.body)), 600) : '';
      const requestBody =
        typeof r.requestBody === 'string'
          ? truncate(redactSensitiveText(r.requestBody), 400)
          : r.requestBody ? truncate(redactSensitiveText(JSON.stringify(r.requestBody)), 400) : '';

      let section = `### ${name}`;
      if (method || url) section += ` [${method} ${url}]`;
      section += `\n- HTTP status received: ${status}`;
      if (error) section += `\n- Request error: ${redactSensitiveText(String(error))}`;
      if (requestBody) section += `\n- Request body sent:\n\`\`\`json\n${requestBody}\n\`\`\``;
      if (failedTests.length > 0) {
        section += `\n- Failed assertions:`;
        for (const a of failedTests) {
          section += `\n  - \`${a.name}\`: ${redactSensitiveText(a.message ?? 'assertion failed')}`;
        }
      }
      if (responseBody) {
        section += `\n- Response body:\n\`\`\`json\n${responseBody}\n\`\`\``;
      }
      failureLines.push(section);
    }
    if (failedCount > 20) {
      failureLines.push(`(${failedCount - 20} more failures omitted — fix the above first)`);
    }
  }

  const evidenceText = [
    ...summaryLines,
    '',
    '## Failed Requests',
    ...failureLines,
  ].join('\n');
  const blocks = [
    ...(knowledge
      ? [`## Business Context (workspace knowledge)\n${untrustedEvidenceBlock('WORKSPACE_KNOWLEDGE', knowledge)}`]
      : []),
    `## Run Summary and Failed Requests\n${untrustedEvidenceBlock('FAILURE_EVIDENCE', redactSensitiveText(evidenceText))}`,
  ];
  const text =
    `I ran an HTTP API test suite and got failures. Please analyze the results and provide:\n\n` +
    `1. **Root cause** for each failure\n` +
    `2. **Specific fixes** (updated URLs, auth headers, request body, environment variables)\n` +
    `3. **Updated pm.test() assertion scripts** where the assertions themselves are wrong\n\n` +
    `${UNTRUSTED_DATA_POLICY}\n\n` +
    blocks.join('\n\n') +
    `\n\nPlease diagnose each failure and provide concrete, actionable fixes.`;

  return {
    description: `Analyze ${failedCount} failure(s) from run "${runId}"`,
    messages: [{ role: 'user', content: { type: 'text', text } }],
  };
}

async function buildSuggestAssertionsPrompt(
  args: Record<string, string>,
  collectionService: ICollectionService,
  runStore: McpRunStore,
  workspaceFolder?: string
): Promise<PromptResult> {
  const col = resolveCollectionByLabel(args.collection, collectionService);
  const flat = flattenRequests(col);
  const rq = args.request.toLowerCase();
  const found =
    flat.find((r) => r.request.id === args.request || r.request.name === args.request) ??
    flat.find((r) => r.request.name.toLowerCase() === rq) ??
    flat.find((r) => r.request.name.toLowerCase().includes(rq));
  if (!found) {
    throw new Error(`Request "${args.request}" not found in collection "${col.name}"`);
  }

  const req = collectionService.getRequestDetail(col.id, found.request.id) ?? found.request;
  const preScript = collectionService.getRequestScript(col.id, req.id, 'pre-request') ?? '';
  const postScript = collectionService.getRequestScript(col.id, req.id, 'post-response') ?? '';

  const businessCtx = requestKnowledgeSource(req, found.folderPath).snapshot().body;
  const knowledge = workspaceKnowledgeSource(workspaceFolder).snapshot().body;

  // Observed response from a completed run
  let observedSection = '';
  if (args.runId) {
    const rec = runStore.get(args.runId);
    if (rec && rec.status !== 'running') {
      const allResults = (rec.allResults as Array<Record<string, unknown>>) ?? [];
      const result = allResults.find(
        (r) => typeof r.name === 'string' && r.name.toLowerCase() === req.name.toLowerCase()
      );
      if (result) {
        const status = result.responseStatus ?? result.status;
        const body =
          typeof result.responseBody === 'string'
            ? truncate(redactSensitiveText(result.responseBody), 1500)
            : '';
        const headers = result.responseHeaders
          ? truncate(redactSensitiveText(JSON.stringify(result.responseHeaders, null, 2)), 500)
          : '';
        observedSection = `## Observed Response (run ${args.runId})\n- Status: ${status}\n`;
        if (headers) observedSection += `- Headers:\n\`\`\`json\n${headers}\n\`\`\`\n`;
        if (body) observedSection += `- Body:\n\`\`\`json\n${body}\n\`\`\`\n`;
      }
    }
  }

  const headersStr =
    req.headers?.filter((h: any) => h.enabled !== false).map((h: any) => `  ${h.key ?? h.name}: ${h.value}`).join('\n') ||
    '  (none)';
  const rawBody = req.body && typeof req.body === 'object' && 'content' in req.body
    ? (req.body as { content?: unknown }).content
    : req.body;
  const bodyStr = rawBody === undefined || rawBody === null
    ? '(no body)'
    : truncate(redactSensitiveText(typeof rawBody === 'string' ? rawBody : JSON.stringify(rawBody, null, 2)), 600);

  const evidenceParts = [
    ...(businessCtx ? [`## Business Context (request docs & OpenAPI contract)`, businessCtx] : []),
    ...(knowledge ? [`## Business Context (workspace knowledge)`, knowledge] : []),
    `## Request: ${req.name}`,
    `- Method: ${req.method}`,
    `- URL: ${req.url ?? '(not set)'}`,
    `- Folder: ${found.folderPath || '(root)'}`,
    `- Description: ${req.description ?? '(none)'}`,
    `## Headers`,
    headersStr,
    `## Body`,
    `\`\`\`json\n${bodyStr}\n\`\`\``,
    ...(preScript ? [`## Pre-Request Script`, `\`\`\`javascript\n${truncate(redactSensitiveText(preScript), 600)}\n\`\`\``] : []),
    ...(observedSection ? [observedSection.trim()] : []),
    `## Existing Post-Response Script`,
    `\`\`\`javascript\n${postScript ? truncate(redactSensitiveText(postScript), 600) : '// (empty — no assertions yet)'}\n\`\`\``,
  ].join('\n\n');

  const text =
    `Please write pm.test() assertion scripts for the following HTTP API request.\n\n` +
    `${UNTRUSTED_DATA_POLICY}\n\n` +
    `${untrustedEvidenceBlock('REQUEST_EVIDENCE', redactSensitiveText(evidenceParts))}\n\n` +
    `## Instructions\n` +
    `Write comprehensive pm.test() assertions for the **post-response script**. Cover:\n` +
    `1. Status code (use the observed status if available, otherwise infer from the endpoint)\n` +
    `2. Response time (reasonable threshold for this type of endpoint)\n` +
    `3. Content-Type header\n` +
    `4. Key response body fields (existence, type, value constraints)\n` +
    `5. Business logic validations specific to this endpoint\n\n` +
    `Assertion API: pm.test(name,fn); pm.response.to.have.status(code)/header(n,v?)/body()/jsonBody()/jsonSchema(s); pm.response.to.be.ok/.success/.error/.clientError/.serverError; pm.expect(v).to.equal(x)/.eql(x)/.have.property(n,v?)/.have.jsonSchema(s)/.be.ok/.true/.false/.null/.empty/.not; pm.response.responseTime(ms),.json(),.text(),.getHeader(n),.cookies.get/one/has/toObject.\n\n` +
    `Use Chai-style assertions (\`pm.expect(...).to...\`). ` +
    `Output only the JavaScript code block, ready to paste into the post-response script.`;

  return {
    description: `Suggest assertions for "${req.name}" in "${col.name}"`,
    messages: [{ role: 'user', content: { type: 'text', text } }],
  };
}

async function buildReviewCollectionPrompt(
  args: Record<string, string>,
  collectionService: ICollectionService,
  workspaceFolder?: string
): Promise<PromptResult> {
  const col = resolveCollectionByLabel(args.collection, collectionService);
  const flat = flattenRequests(col);
  const folders = enumerateFolders(col);

  const collectionCtx = collectionKnowledgeSource(col).snapshot().body;
  const knowledge = workspaceKnowledgeSource(workspaceFolder).snapshot().body;

  const requestSummaries = flat.slice(0, 60).map(({ request, folderPath }) => {
    const postScript = collectionService.getRequestScript(col.id, request.id, 'post-response') ?? '';
    const hasAssertions = postScript.includes('pm.test') || postScript.includes('pm.expect');
    const hasPreScript = !!(collectionService.getRequestScript(col.id, request.id, 'pre-request'));
    return { name: request.name, method: request.method, url: request.url ?? '', folder: folderPath || '(root)', hasPreScript, hasAssertions };
  });

  const noAssertions = requestSummaries.filter((r) => !r.hasAssertions);
  const methodCounts = requestSummaries.reduce((acc, r) => {
    acc[r.method] = (acc[r.method] ?? 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const folderList = folders.map((f) => `  ${f.folderPath} (${f.requestCount} requests)`).join('\n');
  const requestList = requestSummaries
    .map((r) => `  [${r.method}] ${r.folder !== '(root)' ? r.folder + ' / ' : ''}${r.name}${r.hasAssertions ? ' ✓' : ' ⚠ no assertions'}`)
    .join('\n');

  const evidenceParts = [
    ...(collectionCtx ? [`## Business Context (collection)`, collectionCtx] : []),
    ...(knowledge ? [`## Business Context (workspace knowledge)`, knowledge] : []),
    `## Collection: ${col.name}`,
    `- Description: ${col.description ?? '(none)'}`,
    `- Total requests: ${flat.length}`,
    `- Folders: ${folders.length}`,
    `- HTTP methods: ${Object.entries(methodCounts).map(([m, n]) => `${m}(${n})`).join(', ')}`,
    `## Folder Structure`,
    folderList || '  (no folders — all requests at root)',
    `## Requests (✓ = has assertions, ⚠ = missing)`,
    requestList + (flat.length > 60 ? `\n  … (${flat.length - 60} more requests omitted)` : ''),
    `## Coverage Gaps`,
    `Requests without assertions: ${noAssertions.length} / ${flat.length}`,
    noAssertions.slice(0, 10).map((r) => `  - [${r.method}] ${r.name}`).join('\n') +
      (noAssertions.length > 10 ? `\n  … and ${noAssertions.length - 10} more` : ''),
  ].join('\n\n');

  const text =
    `Please review the following HTTP Forge API collection and provide actionable recommendations.\n\n` +
    `${UNTRUSTED_DATA_POLICY}\n\n` +
    `${untrustedEvidenceBlock('COLLECTION_EVIDENCE', redactSensitiveText(evidenceParts))}\n\n` +
    `## Review Criteria\nPlease provide recommendations for:\n` +
    `1. **Naming conventions** — are request and folder names clear and consistent?\n` +
    `2. **Coverage gaps** — what error cases, edge cases, or HTTP methods are missing?\n` +
    `3. **Assertion priority** — which requests without assertions should be fixed first?\n` +
    `4. **Organization** — should any requests be moved into folders or sub-folders?\n` +
    `5. **Authentication** — is auth consistent across requests that need it?\n` +
    `6. **Environment variables** — are URLs and credentials properly parameterized?\n\n` +
    `Be specific: name the exact requests or folders that need attention.`;

  return {
    description: `Review collection "${col.name}" (${flat.length} requests, ${noAssertions.length} without assertions)`,
    messages: [{ role: 'user', content: { type: 'text', text } }],
  };
}

export async function buildReviewSuitePrompt(input: {
  rec: McpRunRecord;
  suite?: TestSuite;
  report: ReviewReport;
}): Promise<string> {
  const { rec, suite, report } = input;
  const severityLabel: Record<string, string> = {
    error: '🔴 error',
    warn: '🟡 warning',
    info: '🔵 info',
  };

  const findingLines = report.findings.map(
    (f, i) =>
      `${i + 1}. [${severityLabel[f.severity] ?? f.severity}] **${f.title}**` +
      (f.requestName ? ` (request: \`${f.requestName}\`)` : '') +
      `\n   ${f.message}` +
      (f.suggestion ? `\n   → ${f.suggestion}` : ''),
  );

  const evidence = [
    `## Run`,
    `- Suite: ${rec.suiteName || suite?.name || '(unnamed)'}`,
    `- Result: ${rec.summary.passed} passed / ${rec.summary.warned ?? 0} warned / ${rec.summary.failed} failed / ${rec.summary.total} total`,
    ...(rec.error ? [`- Run error: ${rec.error}`] : []),
    `## Deterministic Findings`,
    findingLines.length > 0 ? findingLines.join('\n') : '(none)',
  ].join('\n');

  return (
    `A deterministic review of a suite run produced ${report.summary.errors} error(s), ` +
    `${report.summary.warnings} warning(s). Do NOT change severities or dismiss findings — ` +
    `prioritize them and give the developer concrete next steps.\n\n` +
    `${UNTRUSTED_DATA_POLICY}\n\n` +
    `${untrustedEvidenceBlock('REVIEW_EVIDENCE', redactSensitiveText(evidence))}\n\n` +
    `## Your task\n` +
    `1. Rank the findings by what to fix first (1 = most important).\n` +
    `2. For the top 3, give a concrete remediation (exact assertion, config change, or code fix).\n` +
    `3. Note anything the deterministic rules cannot see (spec compliance, business logic) as a ` +
    `separate "Manual review" section.\n` +
    `Keep it under 600 words.`
  );
}


function buildDiagnoseAndRepairPrompt(
  args: Record<string, string>,
  runStore: McpRunStore,
  workspaceFolder?: string
): PromptResult {
  const base = buildAnalyzeTestFailurePrompt(args, runStore, workspaceFolder);
  const environmentLine = args.environment ? `Use explicit environment "${args.environment}" for safe verification only.` : 'Do not request verification unless the user supplies an explicit environment.';
  const text = `${base.messages[0].content.text}\n\n## Repair workflow\n` +
    `1. Call diagnose_run for deterministic clusters/evidence before proposing a fix.\n` +
    `2. Use heal_assertions with draft:true; show the exact diff and evidence to the user.\n` +
    `3. Wait for explicit user approval, then call apply_assertion_repair with the exact proposalId, proposalHash, approved:true. ` +
    `Never invent or reuse an ID/hash after the proposal or script changes.\n` +
    `4. ${environmentLine} Report skipped verification as inconclusive.\n` +
    `5. Never auto-apply a mutation; approval is a host-owned gate.`;
  return { description: base.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
}

function buildDriftMaintenancePrompt(args: Record<string, string>): PromptResult {
  const projectPath = args.projectPath ?? '(workspace default)';
  const text =
    `Plan a drift-maintenance pass for HTTP Forge without applying changes automatically.\n\n` +
    `${UNTRUSTED_DATA_POLICY}\n\n` +
    `${untrustedEvidenceBlock('PROJECT_PATH', redactSensitiveText(projectPath))}\n\n` +
    `1. Call check_drift with the project path and stored fingerprint when available.\n` +
    `2. Summarize affected suites/endpoints and conflict flags.\n` +
    `3. Call propose_update with apply:false to build a reviewable proposal.\n` +
    `4. Show the diff, list conflicts, and wait for explicit approval before any apply.\n` +
    `5. Never auto-merge or overwrite hand-edited user regions.`;
  return {
    description: `Drift maintenance plan for ${projectPath}`,
    messages: [{ role: 'user', content: { type: 'text', text } }],
  };
}

async function buildAssertionQualityPrompt(
  args: Record<string, string>,
  collectionService: ICollectionService,
  runStore: McpRunStore,
  workspaceFolder?: string
): Promise<PromptResult> {
  const base = await buildSuggestAssertionsPrompt(args, collectionService, runStore, workspaceFolder);
  const text = `${base.messages[0].content.text}\n\n## Quality rubric\n` +
    `Evaluate every proposed assertion for: status, content-type, response shape, field values, ` +
    `negative cases, and failure messages. Flag status-only, tautological, or observed-behavior-only ` +
    `tests as warnings; distinguish "matches observed response" from "asserts intended contract". ` +
    `Do not block simple legitimate tests by default — provide severity and a reason.`;
  return { description: base.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
}

function buildRunReviewPrompt(
  args: Record<string, string>,
  runStore: McpRunStore,
  workspaceFolder?: string
): PromptResult {
  const base = buildAnalyzeTestFailurePrompt(args, runStore, workspaceFolder);
  const text = `${base.messages[0].content.text}\n\n## Review task\n` +
    `Summarize the run outcome, group failures by likely cause, identify coverage gaps, ` +
    `and list concrete next actions using tool names. Use diagnose_run for deterministic ` +
    `clusters; do not invent classifications when evidence is missing.`;
  return { description: base.description, messages: [{ role: 'user', content: { type: 'text', text } }] };
}

// ── Public entry point ────────────────────────────────────────────────────────

export async function buildPromptResult(
  name: string,
  args: Record<string, string>,
  collectionService: ICollectionService,
  runStore: McpRunStore,
  workspaceFolder?: string
): Promise<PromptResult> {
  switch (name) {
    case 'analyze-test-failure':
      return buildAnalyzeTestFailurePrompt(args, runStore, workspaceFolder);
    case 'suggest-assertions':
      return buildSuggestAssertionsPrompt(args, collectionService, runStore, workspaceFolder);
    case 'review-collection':
      return buildReviewCollectionPrompt(args, collectionService, workspaceFolder);
    case 'diagnose-and-repair':
      return buildDiagnoseAndRepairPrompt(args, runStore, workspaceFolder);
    case 'drift-maintenance':
      return buildDriftMaintenancePrompt(args);
    case 'assertion-quality':
      return buildAssertionQualityPrompt(args, collectionService, runStore, workspaceFolder);
    case 'run-review':
      return buildRunReviewPrompt(args, runStore, workspaceFolder);
    default:
      throw new Error(
        `Unknown prompt: "${name}". Available: ${MCP_PROMPTS.map((p) => p.name).join(', ')}`
      );
  }
}
