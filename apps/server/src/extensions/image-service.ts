import { randomUUID } from "node:crypto";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { crc32, inflate } from "node:zlib";
import { createExtensionBindings } from "@openwork/types/extension-points";
import { ApiError } from "../errors.js";
import type { RequestContext } from "../routes/registry.js";
import type { ServerConfig, WorkspaceInfo } from "../types.js";
import { openWorkspaceFileForWriting, proveHandleInPlace, WorkspaceFileError } from "../workspace-file-identity.js";

export type ImageProvider = Readonly<{
  version: 1;
  key: string;
  model: string;
  priceMicroUsd: number;
  ready: (signal: AbortSignal) => Promise<boolean>;
  generate: (input: Readonly<{ requestId: string; prompt: string; signal: AbortSignal }>) => Promise<Uint8Array>;
}>;

type ImageCharge = Readonly<{
  requestId: string; provider: string; model: string; workspaceId: string; priceMicroUsd: number;
}>;
type Outcome = "not_dispatched" | "generated" | "unknown";
export type ImageMeter = Readonly<{
  reserve: (charge: ImageCharge, signal: AbortSignal) => Promise<null | { finish: (outcome: Outcome) => Promise<void> }>;
}>;
export type ImageAccess = Pick<RequestContext, "actor" | "tokens" | "approvals"> & { recheck: () => Promise<boolean> };
export type ImageService = Omit<ImageProvider, "priceMicroUsd"> & { readonly priceMicroUsd: number | null };

export function selectedImageProvider(providers: readonly ImageProvider[], meter?: ImageMeter) {
  const bindings = createExtensionBindings<ImageProvider>(
    { id: "models.image", kind: "provider", version: 1 },
    providers.map(({ version, key, model, priceMicroUsd, ready, generate }) => {
      if (!/^[a-z][a-z0-9-]{0,63}$/.test(key) || typeof model !== "string" || !/^[\w./:-]{1,160}$/.test(model)
        || !Number.isSafeInteger(priceMicroUsd) || priceMicroUsd < 0 || typeof ready !== "function" || typeof generate !== "function") {
        throw new Error("Invalid models.image provider");
      }
      if (priceMicroUsd && typeof meter?.reserve !== "function") throw new Error("A paid image provider requires a host meter");
      return { version, key, value: Object.freeze({ version, key, model, priceMicroUsd, ready, generate }) };
    }),
  );
  const keys = bindings.describe().keys;
  if (keys.length > 1) throw new Error("Select only one models.image provider");
  return keys.length ? bindings.get(keys[0]) : undefined;
}

const unzip = promisify(inflate);
const invalid = () => new ApiError(502, "image_invalid", "The provider did not return a supported PNG.");

async function validateBoundedPng(input: Uint8Array) {
  if (!(input instanceof Uint8Array) || input.byteLength > 16 * 1024 ** 2 || input.byteLength < 57) throw invalid();
  const bytes = Buffer.from(input);
  if (bytes.readBigUInt64BE() !== 0x89504e470d0a1a0an || bytes.readUInt32BE(8) !== 13
    || bytes.toString("latin1", 12, 16) !== "IHDR") throw invalid();
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const channels = new Map([[0, 1], [2, 3], [4, 2], [6, 4]]).get(bytes[25]);
  if (!channels || !width || !height || width > 4096 || height > 4096 || bytes[24] !== 8
    || bytes[26] || bytes[27] || bytes[28]) throw invalid();
  const data: Buffer[] = [];
  let offset = 8;
  let ended = false;
  for (let count = 0; count < 4096 && offset + 12 <= bytes.length; count++) {
    const size = bytes.readUInt32BE(offset);
    const type = bytes.toString("latin1", offset + 4, offset + 8);
    const end = offset + 8 + size;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) throw invalid();
    if (type === "IDAT") {
      if (ended) throw invalid();
      data.push(bytes.subarray(offset + 8, end));
    } else if (type === "IEND") {
      if (size || end + 4 !== bytes.length || !data.length) throw invalid();
      const stride = 1 + width * channels;
      const raw = await unzip(Buffer.concat(data), { maxOutputLength: stride * height }).catch(() => { throw invalid(); });
      if (raw.length !== stride * height) throw invalid();
      for (let i = 0; i < raw.length; i += stride) if (raw[i] > 4) throw invalid();
      return bytes;
    } else if (count > 0) {
      if (!/^[a-z][A-Za-z]{3}$/.test(type) || ["acTL", "fcTL", "fdAT"].includes(type)) throw invalid();
      if (data.length) ended = true;
    }
    offset = end + 4;
  }
  throw invalid();
}

function cancelled() {
  return new ApiError(499, "request_aborted", "Request was canceled");
}

async function bounded<T>(signal: AbortSignal, run: () => Promise<T>) {
  if (signal.aborted) throw cancelled();
  const stop = Promise.withResolvers<never>();
  const abort = () => stop.reject(cancelled());
  signal.addEventListener("abort", abort, { once: true });
  try { return await Promise.race([stop.promise, run()]); }
  finally { signal.removeEventListener("abort", abort); }
}

export async function imageReady(provider: ImageService, signal: AbortSignal) {
  const limit = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
  try { return await bounded(limit, () => provider.ready(limit)) === true; }
  catch { return false; }
}

async function render(
  provider: ImageService, meter: ImageMeter | undefined, workspaceId: string, prompt: string,
  signal: AbortSignal, authorize: () => Promise<void>,
) {
  const requestId = randomUUID();
  const { key, model, priceMicroUsd } = provider;
  const unavailable = () => new ApiError(503, "image_accounting_unavailable", "Check image usage before retrying.");
  let reservation;
  if (priceMicroUsd) {
    if (!meter) throw unavailable();
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    const charge = Object.freeze({ requestId, provider: key, model, workspaceId, priceMicroUsd });
    const pending = Promise.resolve().then(() => {
      deadline.throwIfAborted();
      return meter.reserve(charge, deadline);
    });
    try { reservation = await bounded(deadline, () => pending); }
    catch {
      void pending.then(late => late?.finish("not_dispatched")).catch(() => undefined);
      if (signal.aborted) throw cancelled();
      throw unavailable();
    }
    if (reservation === null) throw new ApiError(403, "image_budget_denied", "The image budget did not allow this request.");
    if (typeof reservation?.finish !== "function") throw unavailable();
  }
  let outcome: Outcome = "not_dispatched";
  try {
    await authorize();
    const limit = AbortSignal.any([signal, AbortSignal.timeout(60_000)]);
    let result;
    try {
      result = await bounded(limit, () => {
        outcome = "unknown";
        return provider.generate(Object.freeze({ requestId, prompt, signal: limit }));
      });
    } catch {
      if (signal.aborted) throw cancelled();
      if (limit.aborted) throw new ApiError(504, "image_timeout", "Image generation timed out.");
      throw new ApiError(502, "image_generation_failed", "Image generation failed. Check the outcome before retrying.");
    }
    const bytes = await validateBoundedPng(result);
    outcome = "generated";
    return { bytes, requestId };
  } finally {
    const hold = reservation;
    if (hold) {
      try { await bounded(AbortSignal.timeout(10_000), () => hold.finish(outcome)); }
      catch { throw unavailable(); }
    }
  }
}

export async function generateImageArtifact(
  config: ServerConfig, workspace: WorkspaceInfo, provider: ImageService, meter: ImageMeter | undefined,
  input: { prompt: string; filename: string; signal: AbortSignal }, access?: ImageAccess,
) {
  const { prompt, filename, signal } = input;
  const root = await realpath(workspace.path);
  const path = `artifacts/${filename}.png`;
  const destination = join(root, path);
  const authorize = async () => {
    if (signal.aborted) throw cancelled();
    if (config.readOnly) throw new ApiError(403, "read_only", "This server is read-only.");
    const current = config.workspaces.find(item => item.id === workspace.id);
    if (!current || await realpath(current.path) !== root) throw new ApiError(403, "workspace_changed", "Workspace changed.");
    if (access) {
      const { scope, tokenHash } = access.actor ?? {};
      if (!scope || scope === "viewer" || !tokenHash || !await access.recheck() || !await access.tokens.hasActiveScope(tokenHash, scope)) {
        throw new ApiError(403, "extension_action_denied", "Image generation is not allowed.");
      }
    }
    if (signal.aborted) throw cancelled();
  };
  await authorize();
  if (access || config.approval.mode !== "auto") {
    const approved = access?.actor && await access.approvals.requestApproval({
      workspaceId: workspace.id, actor: access.actor, action: "workspace.file.write", paths: [destination],
      summary: `Generate an image with ${provider.model} (${provider.priceMicroUsd === null ? "provider billing" : `${provider.priceMicroUsd} micro-USD`}) and save ${path}`,
    }, signal);
    if (!approved?.allowed) throw new ApiError(403, "write_denied", "Image write denied.");
    await authorize();
  }
  if (!await imageReady(provider, signal)) {
    if (signal.aborted) throw cancelled();
    throw new ApiError(503, "image_provider_unavailable", "The selected image provider is not ready.");
  }
  await authorize();
  await mkdir(join(root, "artifacts"), { recursive: true });
  const opened = await openWorkspaceFileForWriting(root, destination, null, "Image").catch(error => {
    if (error instanceof WorkspaceFileError) throw new ApiError(409, "image_destination_unavailable", "Choose a new image filename in the workspace.");
    throw error;
  });
  let saved = false;
  try {
    await authorize();
    const result = await render(provider, meter, workspace.id, prompt, signal, authorize);
    await authorize();
    if (!await proveHandleInPlace(opened.info, destination, root)) throw new ApiError(409, "image_destination_changed", "Image destination changed.");
    await opened.handle.writeFile(result.bytes, { signal });
    await opened.handle.sync();
    saved = true;
    return {
      path, bytes: result.bytes.byteLength, workspaceId: workspace.id, model: provider.model,
      provider: provider.key, priceMicroUsd: provider.priceMicroUsd, requestId: result.requestId,
    };
  } finally {
    await opened.handle.close();
    if (!saved && await proveHandleInPlace(opened.info, destination, root)) await rm(destination, { force: true });
  }
}
