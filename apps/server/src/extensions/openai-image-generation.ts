import { resolve, sep } from "node:path";

import { ApiError } from "../errors.js";
import type { EnvService } from "../env-file.js";
import { externalFetch } from "../server-fetch.js";
import { readJson } from "../free-auto/http.js";
import { generateImageArtifact, imageReady, type ImageAccess, type ImageMeter, type ImageProvider, type ImageService } from "./image-service.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";

export const OPENAI_IMAGE_GENERATION_EXTENSION_ID = "openai-image-generation";
const OPENAI_IMAGE_MODEL = "gpt-image-2";

export const OPENAI_IMAGE_GENERATION_EXTENSION_ACTIONS = [
  {
    extensionId: OPENAI_IMAGE_GENERATION_EXTENSION_ID,
    action: "status",
    title: "OpenAI image generation status",
    description: "Check whether OpenAI image generation is configured and ready for OpenWork extension actions.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    extensionId: OPENAI_IMAGE_GENERATION_EXTENSION_ID,
    action: "image_generate",
    title: "Generate image artifact",
    description: "Generate a PNG image artifact using OpenAI image generation with gpt-image-2.",
    inputSchema: {
      type: "object",
      properties: {
        prompt: { type: "string", description: "Image prompt to turn into an artifact." },
        filename: { type: "string", description: "Optional output filename without extension." },
      },
      required: ["prompt"],
      additionalProperties: false,
    },
  },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readStringField(value: unknown, key: string): string {
  if (!isRecord(value)) return "";
  const field = value[key];
  return typeof field === "string" ? field.trim() : "";
}

function slugifyImageArtifactName(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "openwork-image";
}

async function resolveOpenAiImageApiKey(env: EnvService): Promise<string> {
  const records = await env.list();
  return records.find((entry) => entry.key === "OPENWORK_OPENAI_IMAGE_API_KEY")?.value.trim() ||
    records.find((entry) => entry.key === "OPENAI_API_KEY")?.value.trim() ||
    process.env.OPENWORK_OPENAI_IMAGE_API_KEY?.trim() ||
    process.env.OPENAI_API_KEY?.trim() ||
    "";
}

function workspaceForContext(config: ServerConfig, context: Record<string, unknown>): WorkspaceInfo {
  const id = readStringField(context, "workspaceId");
  const candidates = [readStringField(context, "directory"), readStringField(context, "worktree")]
    .filter((value) => value.length > 0)
    .map((value) => resolve(value));

  const matches = config.workspaces.filter(workspace => {
    const root = resolve(workspace.path);
    return (!id || workspace.id === id) && candidates.every(path => path === root || path.startsWith(`${root}${sep}`));
  });
  const workspace = matches[0];
  if (!workspace || matches.length !== 1) throw new ApiError(400, "workspace_required", "Select one workspace for the image.");
  return { ...workspace, path: resolve(workspace.path) };
}

function openAi(env: EnvService): ImageService {
  return {
    version: 1, key: "openai", model: OPENAI_IMAGE_MODEL, priceMicroUsd: null,
    ready: async () => Boolean(await resolveOpenAiImageApiKey(env)),
    async generate({ prompt, signal }) {
      const apiKey = await resolveOpenAiImageApiKey(env);
      if (!apiKey) throw new Error("Image generation is not configured.");
      const response = await externalFetch("https://api.openai.com/v1/images/generations", {
        method: "POST", redirect: "error", signal,
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({ model: OPENAI_IMAGE_MODEL, prompt }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Image request failed.");
      }
      const payload = await readJson(response.body, 24 * 1024 ** 2, signal);
      const data = isRecord(payload) && Array.isArray(payload.data) ? payload.data : [];
      const first = data.find(isRecord);
      if (typeof first?.b64_json !== "string") throw new Error("Missing image data.");
      return Buffer.from(first.b64_json, "base64");
    },
  };
}

export function imageDescriptors(selected?: ImageProvider) {
  if (!selected) return OPENAI_IMAGE_GENERATION_EXTENSION_ACTIONS;
  return OPENAI_IMAGE_GENERATION_EXTENSION_ACTIONS.map(item => item.action === "status"
    ? { ...item, title: "Image generation status", description: `Check whether ${selected.model} is available.` }
    : { ...item, description: `Generate one PNG with ${selected.model} at ${selected.priceMicroUsd} micro-USD.` });
}

export async function callImageAction(
  config: ServerConfig, env: EnvService,
  { action, args, context, signal }: { action: string; args: Record<string, unknown>; context: Record<string, unknown>; signal: AbortSignal },
  selected?: ImageProvider, meter?: ImageMeter, access?: ImageAccess,
) {
  const provider = selected ?? openAi(env);
  if (action === "status") {
    const ready = await imageReady(provider, signal);
    return {
      ok: true,
      extensionId: OPENAI_IMAGE_GENERATION_EXTENSION_ID,
      action,
      result: {
        configured: ready, connected: ready, model: provider.model, error: null,
        ...(selected ? { provider: selected.key, priceMicroUsd: selected.priceMicroUsd } : {}),
      },
      context,
    };
  }
  if (action === "image_generate") {
    const prompt = readStringField(args, "prompt");
    if (!prompt || Buffer.byteLength(prompt) > 32 * 1024) throw new ApiError(400, "invalid_payload", "Provide a prompt up to 32 KiB.");
    const filename = slugifyImageArtifactName(readStringField(args, "filename") || prompt);
    const result = await generateImageArtifact(config, workspaceForContext(config, context), provider, meter, { prompt, filename, signal }, access);
    return {
      ok: true,
      extensionId: OPENAI_IMAGE_GENERATION_EXTENSION_ID,
      action,
      path: result.path,
      result,
      context,
    };
  }
  return null;
}
