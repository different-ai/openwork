const COMBINATOR_KEYS = ["anyOf", "oneOf", "allOf"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

export function anthropicSafeToolSchema(schema: Record<string, unknown>): Record<string, unknown> {
  const key = COMBINATOR_KEYS.find((k) => Array.isArray(schema[k]));
  if (!key) return schema;
  const rawVariants = schema[key];
  if (!Array.isArray(rawVariants)) return schema;

  const variants = rawVariants.filter(isRecord).map(anthropicSafeToolSchema);
  const properties: Record<string, unknown> = isRecord(schema.properties) ? { ...schema.properties } : {};
  const variantRequired: string[][] = [];
  for (const variant of variants) {
    if (isRecord(variant.properties)) {
      for (const [name, property] of Object.entries(variant.properties)) {
        if (!(name in properties)) properties[name] = property;
      }
    }
    variantRequired.push(stringList(variant.required));
  }

  const baseRequired = stringList(schema.required);
  const mergedRequired =
    key === "allOf"
      ? [...new Set([...baseRequired, ...variantRequired.flat()])]
      : [
          ...new Set([
            ...baseRequired,
            ...(variantRequired[0] ?? []).filter((name) => variantRequired.every((set) => set.includes(name))),
          ]),
        ];

  const result: Record<string, unknown> = { ...schema, type: "object", properties };
  for (const combinator of COMBINATOR_KEYS) delete result[combinator];
  const required = mergedRequired.filter((name) => name in properties);
  if (required.length) result.required = required;
  else delete result.required;

  if (key !== "allOf" && variantRequired.some((set) => set.length)) {
    const hint = variantRequired.map((set) => `(${set.length ? set.join(", ") : "none"})`).join(" or ");
    const description = typeof schema.description === "string" && schema.description ? `${schema.description}\n` : "";
    result.description = `${description}Provide fields matching exactly one input variant; variant required fields: ${hint}.`;
  }
  return result;
}

export function sanitizeAnthropicBody(body: string): string | null {
  if (!body.includes("input_schema")) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.tools)) return null;

  let changed = false;
  const tools = parsed.tools.map((tool) => {
    if (!isRecord(tool) || !isRecord(tool.input_schema)) return tool;
    const sanitized = anthropicSafeToolSchema(tool.input_schema);
    if (sanitized === tool.input_schema) return tool;
    changed = true;
    return { ...tool, input_schema: sanitized };
  });
  if (!changed) return null;
  return JSON.stringify({ ...parsed, tools });
}
