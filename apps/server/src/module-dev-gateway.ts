import { z } from "zod";
import { modulePreviewMode } from "./module-preview.js";

const model = z.strictObject({
  provider: z.string().regex(/^ipr_[a-z0-9]{1,128}$/),
  model: z.string().regex(/^gwm_[a-z0-9_]{1,160}$/),
  name: z.string().min(1).max(512),
  providerName: z.string().min(1).max(512),
  npm: z.enum(["@ai-sdk/openai", "@ai-sdk/anthropic", "@ai-sdk/openai-compatible", "@ai-sdk/google"]),
  context: z.int().positive().optional(),
  output: z.int().positive().optional(),
});
const relay = z.strictObject({
  origin: z.url().refine(text => {
    const url = new URL(text);
    return text === url.origin && url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) >= 1024;
  }),
  token: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
  models: z.array(model).min(1).max(2048),
  chosen: model.pick({ provider: true, model: true }),
});

type Provider = {
  name: string; npm: string; options: { baseURL: string; apiKey: string };
  models: Record<string, { name: string; tool_call: boolean; limit?: { context: number; output: number } }>;
};

export function takePreviewProviders(env: NodeJS.ProcessEnv, host = env.OPENWORK_HOST): Record<string, Provider> {
  const raw = env.OPENWORK_DEV_MODULE_GATEWAY;
  if (!raw) return {};
  delete env.OPENWORK_DEV_MODULE_GATEWAY;
  if (modulePreviewMode(env, host) !== "current") {
    throw new Error("Account previews need an isolated local OpenWork server.");
  }
  try {
    const { models, token, origin, chosen } = relay.parse(JSON.parse(raw));
    const result: Record<string, Provider> = {};
    const selected = models.find(item => item.provider === chosen.provider && item.model === chosen.model);
    if (!selected) throw new Error();
    for (const item of [selected, ...models.filter(row => row !== selected)]) {
      const id = "preview-" + item.provider;
      const provider = result[id] ??= {
        name: item.providerName + " · OpenWork Gateway", npm: item.npm, models: {},
        options: { baseURL: origin + "/providers/" + item.provider, apiKey: token },
      };
      if (provider.npm !== item.npm || Object.hasOwn(provider.models, item.model)) throw new Error();
      provider.models[item.model] = {
        name: item.name, tool_call: true,
        ...(item.context && item.output ? { limit: { context: item.context, output: item.output } } : {}),
      };
    }
    return result;
  } catch {
    throw new Error("Invalid local Gateway configuration. Restart the reviewed preview.");
  }
}
