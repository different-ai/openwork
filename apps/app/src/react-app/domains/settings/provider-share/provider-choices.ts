import { OPENWORK_MODELS_PROVIDER_IDS } from "../pages/openwork-models-row";

export type ProviderChoice = { id: string; name: string; connected?: boolean; detail?: string };
const common = ["openai", "anthropic", "google", "openrouter", "mistral", "azure", "amazon-bedrock"];

export function availableProviders(providers: readonly ProviderChoice[], query: string, all: boolean) {
  const search = query.trim().toLowerCase();
  const rank = (id: string) => (common.includes(id) ? common.indexOf(id) : common.length);
  const matches = providers
    .filter((p) => !p.connected && !OPENWORK_MODELS_PROVIDER_IDS.includes(p.id))
    .map((p) => (p.id === "google" && p.name === "Google" ? { ...p, name: "Google Gemini" } : p))
    .filter((p) => `${p.name} ${p.id}`.toLowerCase().includes(search))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
  const more = !all && !search && matches.length > 5;
  return { items: more ? matches.slice(0, 5) : matches, more };
}
