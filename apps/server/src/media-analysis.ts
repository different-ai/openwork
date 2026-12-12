import { constants, createWriteStream } from "node:fs";
import { mkdtemp, open, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { recordingMime, resolveMediaCapabilities } from "@openwork/types/den/media-capabilities";
import type { CloudProviderDenSession } from "./cloud-provider-sync.js";
import { ApiError } from "./errors.js";
import { gatewayBase } from "./gateway-quota.js";
import { analyzeRecording } from "./media-responses.js";
import { analyzeVertexSource } from "./media-vertex.js";
import { writeMediaExcerpt } from "./media-decoder.js";
import { providerProxyBaseAllowed, type ProviderProxyFetch } from "./opencode-v2-inference-proxy.js";

const providerIdSchema = z.string().regex(/^ipr_[a-z0-9]{1,128}$/);
const modelIdSchema = z.string().regex(/^gwm_[a-z0-9_]{1,160}$/);
const requestSchema = z.object({
  path: z.string().max(1024).regex(/^chat-attachments\/[^/\\\x00-\x1f]+\/[^/\\\x00-\x1f]+$/)
    .refine(path => !path.split("/").some(part => part === "." || part === "..")),
  providerId: providerIdSchema, model: modelIdSchema, question: z.string().trim().min(1).max(32_000),
}).strict();
const org = z.object({ features: z.object({ mediaUnderstanding: z.literal(true) }) });
const providerSchema = z.object({
  id: z.string(), name: z.string().optional(), credentialStatus: z.string().optional(),
  providerConfig: z.object({ npm: z.string(), api: z.string().optional(), options: z.object({ baseURL: z.string().optional() }).optional() }),
  models: z.array(z.object({ id: z.string(), upstreamModelId: z.string().nullish(), config: z.object({ modalities: z.unknown().optional(), type: z.unknown().optional() }).nullish() })),
});
const connection = z.object({ inferenceProvider: providerSchema.extend({ apiKey: z.string().regex(/^ow_gw_[A-Za-z0-9_-]+$/) }) });
const inventory = z.object({ inferenceProviders: z.array(z.unknown()) });
const unavailable = () => new ApiError(403, "media_unavailable", "Recording analysis is not available for this organization or model.");
const missing = () => new ApiError(400, "invalid_recording", "Choose a supported recording in this workspace.");

type Target = { providerId: string; model: string };
export type MediaSession = { currentSession: () => CloudProviderDenSession | null; signal: AbortSignal; fetcher?: ProviderProxyFetch };
export type MediaWindow = { kind: "audio" | "video"; start: number; end: number };

function routes(provider: z.infer<typeof providerSchema>, mime: string) {
  if (!providerIdSchema.safeParse(provider.id).success || (provider.credentialStatus && provider.credentialStatus !== "ready")) return [];
  return provider.models.flatMap(model => {
    if (!modelIdSchema.safeParse(model.id).success || !model.upstreamModelId) return [];
    const caps = resolveMediaCapabilities({ npm: provider.providerConfig.npm, upstreamModelId: model.upstreamModelId, modalities: model.config?.modalities, modelType: model.config?.type });
    if (!caps.protocol || ![...caps.audio, ...caps.video].includes(mime)) return [];
    return [{ providerId: provider.id, model: model.id, upstream: model.upstreamModelId, protocol: caps.protocol, formats: [...caps.audio, ...caps.video] }];
  });
}

async function snapshot(workspace: string, relative: string, dest: string, limit: number, signal: AbortSignal) {
  const source = join(await realpath(workspace), relative);
  if (await realpath(source) !== source) throw missing();
  const file = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || !info.size || info.nlink !== 1 || await realpath(source) !== source) throw missing();
    if (info.size > limit) throw new ApiError(413, "recording_too_large", "Choose a shorter recording for analysis.");
    await pipeline(file.createReadStream({ end: info.size - 1 }), createWriteStream(dest, { flags: "wx", mode: 0o600 }), { signal });
  } finally { await file.close(); }
}

export async function analyzeAttachment(input: MediaSession & { workspace: string; body: unknown }) {
  const parsed = requestSchema.safeParse(input.body);
  if (!parsed.success) throw missing();
  const { path, model, providerId, question } = parsed.data;
  return analyzeWorkspaceMedia({ ...input, path: join(".opencode", "openwork", "inbox", path), question, target: { providerId, model } });
}

type MediaRequest = MediaSession & { workspace: string; path: string; question: string; window?: MediaWindow } & (
  | { target: Target; approve?: never }
  | { target?: never; approve: (description: string) => Promise<void> }
);

export async function analyzeWorkspaceMedia(input: MediaRequest) {
  const { path, question, window } = input;
  if (path.split(/[/\\]/).some(segment => segment === ".." || !segment || segment === ".")) throw missing();
  const extension = extname(path).toLowerCase();
  const mime = window ? (window.kind === "audio" ? "audio/mpeg" : "video/mp4") : recordingMime(path);
  if (!mime || !recordingMime(path)) throw missing();
  const session = input.currentSession();
  if (!session || !providerProxyBaseAllowed(session.baseUrl)) throw unavailable();
  const check = () => {
    input.signal.throwIfAborted();
    const now = input.currentSession();
    if (!now || now.token !== session.token || now.baseUrl !== session.baseUrl || now.orgId !== session.orgId) throw unavailable();
  };
  const fetcher = input.fetcher ?? fetch;
  const lookup = async (route: string) => {
    check();
    const response = await fetcher(`${session.baseUrl.replace(/\/+$/, "")}${route}`, {
      redirect: "error", signal: AbortSignal.any([input.signal, AbortSignal.timeout(15_000)]), headers: {
        authorization: `Bearer ${session.token}`, "x-openwork-org-id": session.orgId,
        "x-openwork-legacy-org-id": session.orgId, accept: "application/json" },
    });
    if (!response.ok) { await response.body?.cancel(); throw unavailable(); }
    return response.json();
  };
  const choose = async () => {
    if (!org.safeParse(await lookup("/v1/org")).success) throw unavailable();
    if (input.target) return input.target;
    const list = inventory.parse(await lookup("/v1/inference-providers?scope=usable"));
    const candidates = list.inferenceProviders.flatMap(raw => {
      const provider = providerSchema.safeParse(raw);
      return provider.success ? routes(provider.data, mime) : [];
    });
    const selected = candidates.find(route => route.protocol === "responses") ?? candidates[0];
    if (!selected) throw unavailable();
    return selected;
  };
  let temp: string | undefined;
  try {
    const { providerId, model } = await choose();
    const connect = async () => {
      const result = connection.safeParse(await lookup(`/v1/inference-providers/${providerId}/connect`));
      if (!result.success) throw unavailable();
      const provider = result.data.inferenceProvider;
      const config = provider.providerConfig;
      const base = gatewayBase(providerId, config.api ?? config.options?.baseURL);
      const route = routes(provider, mime).find(item => item.model === model);
      if (provider.id !== providerId || !base || !providerProxyBaseAllowed(base.href) || !route) throw unavailable();
      check();
      return { ...route, name: provider.name, base: base.href, key: provider.apiKey };
    };
    let route = await connect();
    if (input.approve) {
      const media = window ? `excerpt ${window.start}-${window.end}s` : route.protocol === "responses" && mime.startsWith("video/") ? "requested frames and audio" : "full recording";
      const provider = route.protocol === "responses" ? "OpenAI" : "Google";
      await input.approve(`Send ${media} from ${JSON.stringify(path)} and this question to ${provider} ${route.upstream} (${route.name ?? providerId})? Question: ${JSON.stringify(question)}. The chat will receive the findings. This uses your model budget.`);
      if (!org.safeParse(await lookup("/v1/org")).success) throw unavailable();
      const confirmed = await connect();
      if (route.base !== confirmed.base || route.upstream !== confirmed.upstream || route.protocol !== confirmed.protocol || route.name !== confirmed.name) throw unavailable();
      route = confirmed;
    }
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(180_000)]);
    const vertex = route.protocol === "vertex";
    const limit = mime.startsWith("audio/") ? 512 : 1024;
    temp = await mkdtemp(join(tmpdir(), "openwork-recording-"));
    const local = join(temp, `recording${extension}`);
    await snapshot(input.workspace, path, local, limit * 1024 * 1024, signal);
    const file = window ? join(temp, window.kind === "audio" ? "excerpt.mp3" : "excerpt.mp4") : local;
    if (window) await writeMediaExcerpt({ ...window, path: local, destination: file, signal });
    const analyze = vertex ? (request: Parameters<typeof analyzeVertexSource>[0]) => analyzeVertexSource(request, route.formats) : analyzeRecording;
    const suffix = vertex ? `models/${model}:generateContent` : "responses";
    const analysis = await analyze({ path: file, mime, question, model, signal, send: async body => {
      check();
      return fetcher(`${route.base}/${suffix}`, { method: "POST", redirect: "error", signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${route.key}` },
        body: JSON.stringify(vertex ? body : { ...body, model }),
      });
    } });
    check();
    return { analysis };
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(502, "recording_analysis_failed", "Could not analyze this recording. Check the format, duration and local media tools, or try a shorter clip.");
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true });
  }
}
