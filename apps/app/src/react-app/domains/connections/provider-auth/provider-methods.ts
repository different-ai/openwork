import { z } from "zod";
import type { ProviderAuthMethod } from "./store";
import { t } from "@/i18n";

const scalar = z.union([z.string(), z.number(), z.boolean()]);
const value = z.union([scalar, z.array(z.string())]);
const field = z.object({
  key: z.string(), type: z.enum(["string", "integer", "number", "boolean", "multiselect", "external"]),
  title: z.string().optional(), description: z.string().optional(), hidden: z.boolean().optional(),
  placeholder: z.string().optional(), required: z.boolean().optional(), default: value.optional(),
  options: z.array(z.object({ value: z.string(), label: z.string() })).optional(), custom: z.boolean().optional(),
  minimum: z.number().optional(), maximum: z.number().optional(), minLength: z.number().optional(), maxLength: z.number().optional(),
  minItems: z.number().optional(), maxItems: z.number().optional(), url: z.string().optional(),
  when: z.array(z.object({ key: z.string(), op: z.enum(["eq", "neq"]), value: scalar })).optional(),
});
export type ProviderField = z.infer<typeof field>;
export type ProviderAnswers = Record<string, z.infer<typeof value>>;
const integration = z.object({ id: z.string(), methods: z.array(z.unknown()) });
const method = z.object({
  type: z.enum(["oauth", "key"]), id: z.string().optional(), label: z.string().optional(),
  form: z.array(field).optional(),
});

export function integrationMethods(items: unknown[], apiKeyLabel: string): Record<string, ProviderAuthMethod[]> {
  const result: Record<string, ProviderAuthMethod[]> = {};
  for (const item of items) {
    const entry = integration.safeParse(item);
    if (!entry.success) continue;
    const parsed = entry.data;
    const available: ProviderAuthMethod[] = [];
    for (const raw of parsed.methods) {
      const parsedMethod = method.safeParse(raw);
      if (!parsedMethod.success) continue;
      const { type, id, label, form } = parsedMethod.data;
      if (type === "oauth" && !id) continue;
      available.push({
        type: type === "key" ? "api" : "oauth", label: label || (type === "key" ? apiKeyLabel : t("den.signin_button")),
        ...(type === "oauth" ? { methodID: id } : {}), ...(form ? { form } : {}),
      });
    }
    if (available.length) result[parsed.id] = available;
  }
  return result;
}

export function providerFormState(fields: ProviderField[] = [], inputs: ProviderAnswers) {
  const answer: ProviderAnswers = {};
  const visible: ProviderField[] = [];
  let ready = true;
  for (const field of fields) {
    if (field.when && !field.when.every(condition => {
      const previous = answer[condition.key];
      if (previous === undefined) return false;
      const matches = Array.isArray(previous) ? previous.some(item => item === condition.value) : previous === condition.value;
      return condition.op === "eq" ? matches : !matches;
    })) continue;
    if (!field.hidden) visible.push(field);
    if (field.type === "external") continue;
    const input = inputs[field.key] ?? field.default;
    if (input === undefined || input === "" || (Array.isArray(input) && !input.length)) {
      if (field.required && !field.hidden) ready = false;
      continue;
    }
    answer[field.key] = input;
    if (Array.isArray(input) && (input.length < (field.minItems ?? 0) || input.length > (field.maxItems ?? Infinity))) ready = false;
  }
  return { answer, visible, ready };
}

const legacyMethods = z.record(z.string(), z.array(z.object({
  type: z.enum(["api", "oauth", "cloud", "external"]), label: z.string(),
})));
export function legacyProviderMethods(data: unknown): Record<string, ProviderAuthMethod[]> {
  return legacyMethods.parse(data);
}
