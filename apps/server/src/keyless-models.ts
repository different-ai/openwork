import { z } from "zod";
import { readBoundedBody } from "./free-auto/http.js";
import { readRelaySettings } from "./free-auto/settings.js";
import { KEYLESS_ANONYMOUS_KEY, KEYLESS_MODELS_URL, KEYLESS_PROVIDER_ID } from "./keyless-provider.js";
import { organizationAllowlistsProviders } from "./organization-provider-gate.js";
import { mergeRuntimeProviderUpdate, readGlobalRuntimeOpencodeConfig, runtimeProviderMap, writeGlobalRuntimeOpencodeConfig } from "./runtime-opencode-config-store.js";
import { externalFetch } from "./server-fetch.js";
import type { ServerConfig } from "./types.js";

const CATALOG_BODY_LIMIT = 16 * 1024 * 1024;
const CATALOG_TIMEOUT_MS = 15_000;
const REFRESH_MS = 6 * 60 * 60_000;
const OFFERED_MODELS = [
  "kilo-auto/free",
  "reflection/beam-contributor",
  "particle-ai/particle-1:free",
  "upstage/solar-mini-4-5-free",
  "nvidia/nemotron-3.5-super-vl:free",
];

const catalogSchema = z.object({ data: z.array(z.unknown()) });
const modelSchema = z.object({
  id: z.enum(OFFERED_MODELS),
  name: z.string().min(1).max(200),
  isFree: z.literal(true),
  pricing: z.object({ prompt: z.coerce.number().refine((price) => price === 0), completion: z.coerce.number().refine((price) => price === 0) }),
  context_length: z.number().positive(),
  top_provider: z.object({ max_completion_tokens: z.number().positive() }),
  architecture: z.object({ input_modalities: z.array(z.string()), output_modalities: z.array(z.string()).refine((output) => output.length === 1 && output[0] === "text") }),
  supported_parameters: z.array(z.string()).refine((supported) => supported.includes("tools")),
});

export function keylessModels(catalog: unknown): Record<string, Record<string, unknown>> {
  return Object.fromEntries(catalogSchema.parse(catalog).data.flatMap((entry) => {
    const model = modelSchema.safeParse(entry);
    if (!model.success) return [];
    const { id, name, context_length: context, top_provider: { max_completion_tokens: output }, architecture } = model.data;
    const images = architecture.input_modalities.includes("image");
    return [[id, {
      name: name.replace(/ \(free\)$/i, ""),
      tool_call: true,
      attachment: images,
      cost: { input: 0, output: 0 },
      limit: { context, output: Math.min(output, context) },
      modalities: { input: images ? ["text", "image"] : ["text"], output: ["text"] },
    }]];
  }));
}

export function keylessProvider(models: Record<string, Record<string, unknown>>): Record<string, unknown> {
  return { name: "Kilo (Free)", npm: "@ai-sdk/openai-compatible", options: { baseURL: KEYLESS_MODELS_URL, apiKey: KEYLESS_ANONYMOUS_KEY }, models };
}

async function readCatalog(signal: AbortSignal): Promise<unknown> {
  const response = await externalFetch(`${KEYLESS_MODELS_URL}/models`, { headers: { Accept: "application/json" }, signal, redirect: "error", credentials: "omit" });
  if (!response.ok) throw new Error(`The free model list answered ${response.status}.`);
  return JSON.parse(new TextDecoder().decode(await readBoundedBody(response.body, CATALOG_BODY_LIMIT, signal)));
}

export type KeylessModels = { setEnabled: (enabled: boolean) => Promise<boolean>; refresh: () => Promise<boolean>; stop: () => void };

export function createKeylessModels(input: {
  config: ServerConfig;
  onChange: () => void;
  onError?: (message: string) => void;
  environment?: NodeJS.ProcessEnv;
  readCatalog?: (signal: AbortSignal) => Promise<unknown>;
}): KeylessModels {
  const { config } = input;
  const { disabledByEnvironment } = readRelaySettings(input.environment ?? process.env);
  const read = input.readCatalog ?? readCatalog;
  const stopped = new AbortController();
  let timer: ReturnType<typeof setInterval> | null = null;
  let enabled: boolean | null = null;
  let queue: Promise<unknown> = Promise.resolve();

  const save = async (provider: Record<string, unknown> | null) => {
    let changed = false;
    await writeGlobalRuntimeOpencodeConfig(config, (snapshot) => {
      const current = runtimeProviderMap(snapshot)[KEYLESS_PROVIDER_ID] ?? null;
      changed = JSON.stringify(current) !== JSON.stringify(provider);
      return changed ? { ...snapshot, provider: mergeRuntimeProviderUpdate(snapshot.provider, { [KEYLESS_PROVIDER_ID]: provider }) } : snapshot;
    });
    if (changed) input.onChange();
    return changed;
  };

  const run = async () => {
    if (enabled === null || config.readOnly || stopped.signal.aborted) return false;
    const { managedPolicy } = await readGlobalRuntimeOpencodeConfig(config);
    if (!enabled || disabledByEnvironment || organizationAllowlistsProviders(managedPolicy)) return save(null);
    const models = keylessModels(await read(AbortSignal.any([stopped.signal, AbortSignal.timeout(CATALOG_TIMEOUT_MS)])));
    if (stopped.signal.aborted || !enabled) return false;
    return save(Object.keys(models).length ? keylessProvider(models) : null);
  };

  const refresh = () => {
    const next = queue.then(run).catch((error: unknown) => {
      if (!stopped.signal.aborted) input.onError?.(error instanceof Error ? error.message : "The free model list could not be read.");
      return false;
    });
    queue = next;
    return next;
  };

  return {
    setEnabled: async (next) => {
      if (next === enabled) return false;
      enabled = next;
      if (timer) clearInterval(timer);
      timer = next ? setInterval(() => void refresh(), REFRESH_MS) : null;
      timer?.unref();
      return refresh();
    },
    refresh,
    stop: () => {
      stopped.abort();
      if (timer) clearInterval(timer);
    },
  };
}
