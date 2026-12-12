/** Shared helpers for MCP tool schema builders. */
export function enumProp(description: string, values: readonly string[]): Record<string, unknown> {
  const base: Record<string, unknown> = { type: 'string', description };
  if (values.length > 0) base.enum = [...values];
  return base;
}
