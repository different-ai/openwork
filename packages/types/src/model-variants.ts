// Kept dependency-free so the standalone OpenCode plugin can bundle the same catalog projection.
export const reasoningEfforts = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
type Effort = typeof reasoningEfforts[number];
type Config = Record<string, unknown>;
const record = (value: unknown): Config =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? { ...value } : {};
const isEffort = (value: unknown): value is Effort => reasoningEfforts.some(effort => effort === value);

/** OpenCode uses the model's reasoning capability for the selected API. A
 * provider default (v1 null, v2 "default") is not a selectable effort. */
export function catalogReasoning(config: Config) {
  const reasoning = record(record(config.capabilities).reasoning);
  const v2 = typeof reasoning.supported === "boolean";
  const supported = v2 ? reasoning.supported : config.reasoning;
  const options = Array.isArray(config.reasoning_options) ? config.reasoning_options : [];
  const option = options.find(value => record(value).type === "effort");
  const values = v2 ? reasoning.effort : record(option).values;
  const efforts = supported !== false && Array.isArray(values) ? [...new Set(values.filter(isEffort))] : [];
  return { supported: typeof supported === "boolean" ? supported : undefined, efforts, declared: Array.isArray(values) };
}

/** Keep the declared effort, never the provider's arbitrary request overlays. */
export function catalogEffortVariants(config: Config, protocol: "openai-responses" | "openai" | "google" | "anthropic") {
  const { supported, efforts } = catalogReasoning(config);
  if (supported === false) return [];
  const explicit = record(config.variants);
  const variants: { id: string; effort: Effort }[] = [];
  const add = (id: string, effort: unknown) => {
    if (!isEffort(effort) || (protocol === "anthropic" && effort === "minimal")) return;
    if (/^[a-z0-9_-]{1,40}$/.test(id) && !/^ow_(?:persist|behavior)_/.test(id)) variants.push({ id, effort });
  };
  for (const effort of efforts) if (!Object.hasOwn(explicit, effort)) add(effort, effort);
  for (const [id, value] of Object.entries(explicit)) {
    const settings = record(value);
    if (settings.disabled === true) continue;
    if (protocol === "anthropic") add(id, record(settings.thinking).type === "disabled" ? "none" : settings.effort);
    else if (protocol === "google") add(id, record(settings.thinkingConfig).thinkingLevel);
    else add(id, settings.reasoningEffort);
  }
  return variants;
}
