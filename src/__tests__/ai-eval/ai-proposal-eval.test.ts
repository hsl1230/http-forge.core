import { describe, expect, it } from 'vitest';
import { AiProposalService } from '../../infrastructure/ai/proposals/proposal-service';
import {
  AssertionProposalValidator,
  EnvironmentProposalValidator,
  OpenApiProposalValidator,
  SuiteProposalValidator,
} from '../../infrastructure/ai/proposals/validators';
import type { AiArtifactProposal } from '../../infrastructure/ai/proposals/types';
import { enhanceCollection } from '../../infrastructure/analysis/collection-enhancer';
import type { EnhanceCollectionService } from '../../infrastructure/analysis/collection-enhancer';
import type { IAiProvider } from '../../infrastructure/ai/ai-provider';
import type { Collection, CollectionRequestItem } from '../../types/collection';

const validScript = `pm.test('status is 200', () => { pm.response.to.have.status(200); });`;
const invalidScript = `pm.test('broken', () => {`;

describe('OpenApiProposalValidator', () => {
  it('accepts a minimal 3.0 document', async () => {
    const validator = new OpenApiProposalValidator();
    const result = await validator.validate({
      openapi: '3.0.0',
      info: { title: 'Pets', version: '1.0.0' },
      paths: { '/pets': { get: { responses: { 200: { description: 'ok' } } } } },
    });

    expect(result.valid).toBe(true);
    expect(result.fatal).toEqual([]);
  });

  it('rejects unresolved local $refs', async () => {
    const validator = new OpenApiProposalValidator();
    const result = await validator.validate({
      openapi: '3.0.0',
      info: { title: 'Pets', version: '1.0.0' },
      paths: {
        '/pets': {
          get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Missing' } } } } } },
        },
      },
    });

    expect(result.valid).toBe(false);
    expect(result.fatal.join(' ')).toContain('unresolved local $ref');
  });

  it('rejects non-3.0 versions', async () => {
    const result = await new OpenApiProposalValidator().validate({
      openapi: '3.1.0',
      info: { title: 'Pets', version: '1.0.0' },
      paths: { '/pets': { get: {} } },
    });

    expect(result.valid).toBe(false);
    expect(result.fatal.join(' ')).toContain('3.0.x');
  });
});

describe('SuiteProposalValidator', () => {
  const suite = {
    id: 'suite-1',
    name: 'Smoke',
    config: { iterations: 1 },
    nodes: [
      { type: 'request', request: { requestId: 'req-1' } },
    ],
  };

  it('accepts known request ids', async () => {
    const result = await new SuiteProposalValidator().validate(suite, {
      knownRequestIds: ['req-1'],
    });
    expect(result.valid).toBe(true);
  });

  it('rejects unknown request ids by default and downgrades on request', async () => {
    const validator = new SuiteProposalValidator();
    const strict = await validator.validate(suite, { knownRequestIds: ['other'] });
    expect(strict.valid).toBe(false);

    const lenient = await validator.validate(suite, {
      knownRequestIds: ['other'],
      allowUnknownRequestIds: true,
    });
    expect(lenient.valid).toBe(true);
    expect(lenient.warnings.join(' ')).toContain('unknown request id');
  });

  it('rejects script syntax errors', async () => {
    const result = await new SuiteProposalValidator().validate({
      ...suite,
      nodes: [{ type: 'script', script: invalidScript }],
    });
    expect(result.valid).toBe(false);
  });
});

describe('AssertionProposalValidator', () => {
  it('rejects syntactically invalid assertions', async () => {
    const result = await new AssertionProposalValidator().validate(invalidScript);
    expect(result.valid).toBe(false);
    expect(result.fatal.length).toBe(1);
  });

  it('reports recorded-response failures as warnings, not fatal errors', async () => {
    const result = await new AssertionProposalValidator().validate(validScript, {
      assertionRunner: () => ({
        passed: [],
        failed: [{ name: 'status is 200', error: 'expected 200 but got 500' }],
      }),
    });

    expect(result.valid).toBe(true);
    expect(result.warnings.join(' ')).toContain('expected 200 but got 500');
  });
});

describe('EnvironmentProposalValidator', () => {
  it('rejects secret-looking values in committed environment files', async () => {
    const result = await new EnvironmentProposalValidator().validate(
      { API_TOKEN: 'super-secret-token-value' },
      { targetPath: 'assets/environments/environments.json' },
    );
    expect(result.valid).toBe(false);
  });

  it('allows secrets in *.local.json files', async () => {
    const result = await new EnvironmentProposalValidator().validate(
      { API_TOKEN: 'super-secret-token-value' },
      { targetPath: 'assets/environments/environments.local.json' },
    );
    expect(result.valid).toBe(true);
  });
});

describe('AiProposalService.apply', () => {
  it('refuses to apply a proposal with fatal validation issues', async () => {
    const service = new AiProposalService({ validators: [new AssertionProposalValidator()] });
    const proposal = await service.propose('assertions', invalidScript);
    await expect(service.apply(proposal, () => undefined)).rejects.toThrow(/Refusing to apply/);
  });

  it('applies the normalized artifact and returns provenance', async () => {
    const service = new AiProposalService({ validators: [new EnvironmentProposalValidator()] });
    const proposal = await service.propose(
      'environment',
      [{ key: 'BASE_URL', value: 'https://api.example.com' }],
      { targetPath: 'env.local.json' },
    );

    let applied: unknown;
    const result = await service.apply(proposal, (artifact) => {
      applied = artifact;
      return 'saved';
    });

    expect(applied).toEqual({ BASE_URL: 'https://api.example.com' });
    expect(result.result).toBe('saved');
    expect(result.provenance).toMatchObject({ ai_generated: true, kind: 'environment' });
  });
});

describe('AI eval: enhanceCollection with a mock provider', () => {
  it('applies valid generated scripts and drops invalid ones', async () => {
    const requests: CollectionRequestItem[] = [
      { type: 'request', id: 'req-1', name: 'One', method: 'GET', url: 'https://api.example.com/one' },
      { type: 'request', id: 'req-2', name: 'Two', method: 'GET', url: 'https://api.example.com/two' },
    ];
    const collection: Collection = { id: 'col-1', name: 'Eval', items: requests };
    const service: EnhanceCollectionService = {
      getRequestDetail: (_collectionId, requestId) => requests.find((request) => request.id === requestId),
      saveCollection: async () => undefined,
    };
    const provider: IAiProvider = {
      complete: async () => JSON.stringify([
        { id: 'req-1', body: null, testScript: validScript },
        { id: 'req-2', body: null, testScript: invalidScript },
      ]),
    };
    const proposals: Array<AiArtifactProposal<unknown>> = [];

    await enhanceCollection(collection, service, provider, undefined, {
      onProposal: (proposal) => proposals.push(proposal),
    });

    expect(requests[0].scripts?.postResponse).toBe(validScript);
    expect(requests[1].scripts?.postResponse).toBeUndefined();
    expect(proposals).toHaveLength(2);
    expect(proposals[0].validation.valid).toBe(true);
    expect(proposals[1].validation.valid).toBe(false);
  });
});
