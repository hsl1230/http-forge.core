/**
 * Response Assertion Generator
 *
 * Deterministically derives `pm.test()` assertions from one observed response
 * sample (status, content type, body). Used by browser-traffic → API test
 * generation so captured requests arrive with a runnable post-response script
 * instead of an empty test tab.
 *
 * No AI call: the output is derived only from what was observed, so it stays
 * deterministic and cannot invent a contract the server did not exhibit.
 */

export interface ResponseSample {
  /** Observed HTTP status (e.g. 200). */
  status?: number;
  /** Observed response Content-Type header. */
  contentType?: string;
  /** Observed response body text. */
  body?: string;
}

/**
 * Build a Postman-compatible post-response script from one response sample.
 * Returns '' when the sample has nothing worth asserting.
 */
export function generateAssertionsFromResponse(sample: ResponseSample): string {
  const lines: string[] = [];
  const status = sample.status;
  const contentType = (sample.contentType ?? '').toLowerCase();
  const json = parseJsonBody(sample.body);

  if (typeof status === 'number') {
    lines.push(
      `pm.test(${quote(`Status code is ${status}`)}, function () {\n` +
        `    pm.response.to.have.status(${status});\n` +
        `});`
    );
  }

  if (contentType.includes('json')) {
    lines.push(
      `pm.test("Content-Type is JSON", function () {\n` +
        `    pm.expect(pm.response.headers.get("Content-Type") || "").to.include("application/json");\n` +
        `});`
    );
  }

  if (json !== undefined) {
    lines.push('const json = pm.response.json();');

    if (Array.isArray(json)) {
      lines.push(
        `pm.test("Response body is an array", function () {\n` +
          `    pm.expect(json).to.be.an("array");\n` +
          `});`
      );
      const first = json[0];
      if (isPlainObject(first)) {
        lines.push(...objectAssertions('json[0]', first));
      }
    } else if (isPlainObject(json)) {
      lines.push(
        `pm.test("Response body is an object", function () {\n` +
          `    pm.expect(json).to.be.an("object");\n` +
          `});`
      );
      lines.push(...objectAssertions('json', json));
    }
  }

  return lines.join('\n\n');
}

function objectAssertions(
  expression: string,
  value: Record<string, unknown>
): string[] {
  const assertions: string[] = [];
  const keys = Object.keys(value).slice(0, 12);
  for (const key of keys) {
    const prop = `${expression}[${quote(key)}]`;
    assertions.push(
      `pm.test(${quote(`Response has "${key}"`)}, function () {\n` +
        `    pm.expect(${prop}).to.not.be.undefined;\n` +
        `});`
    );

    const item = value[key];
    const typeAssertion = typeCheck(prop, item);
    if (typeAssertion) {
      assertions.push(
        `pm.test(${quote(`"${key}" ${typeAssertion.label}`)}, function () {\n` +
          `    ${typeAssertion.code}\n` +
          `});`
      );
    }
  }
  return assertions;
}

function typeCheck(
  expression: string,
  value: unknown
): { label: string; code: string } | undefined {
  if (value === null) {
    return {
      label: 'is null',
      code: `pm.expect(${expression}).to.equal(null);`,
    };
  }
  if (Array.isArray(value)) {
    return {
      label: 'is an array',
      code: `pm.expect(${expression}).to.be.an("array");`,
    };
  }
  switch (typeof value) {
    case 'string':
      return {
        label: 'is a string',
        code: `pm.expect(${expression}).to.be.a("string");`,
      };
    case 'number':
      return {
        label: 'is a number',
        code: `pm.expect(${expression}).to.be.a("number");`,
      };
    case 'boolean':
      return {
        label: 'is a boolean',
        code: `pm.expect(${expression}).to.be.a("boolean");`,
      };
    case 'object':
      return {
        label: 'is an object',
        code: `pm.expect(${expression}).to.be.an("object");`,
      };
    default:
      return undefined;
  }
}

function parseJsonBody(body: string | undefined): unknown {
  if (!body || !body.trim()) return undefined;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON-string literal for embedding in generated JavaScript. */
function quote(value: string): string {
  return JSON.stringify(value);
}
