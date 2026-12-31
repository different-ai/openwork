import type { OpenworkServerClient } from "@/app/lib/openwork-server";
import type { OpenTarget } from "../../artifacts/open-target";

type Preview = { blob: Blob; scaled: boolean };
type Read = (signal: AbortSignal) => Promise<Blob>;
type Job = {
  controller: AbortController;
  consumers: number;
  priority: number;
  result: Promise<Preview>;
  start: () => void;
};
const clients = new WeakMap<OpenworkServerClient, number>();
let nextClient = 0;
const cached = new Map<string, Preview>();
const pending = new Map<string, Job>();
const waiting = new Set<Job>();
let bytes = 0;
let active = 0;
const MAX_BYTES = 24 * 1024 * 1024;
const MAX_ENTRIES = 128;
const MAX_PARALLEL = 4;
const MAX_BACKGROUND = 1;

function remember(key: string, preview: Preview) {
  if (preview.blob.size > MAX_BYTES) return;
  cached.set(key, preview);
  bytes += preview.blob.size;
  for (const [id, entry] of cached) {
    if (bytes <= MAX_BYTES && cached.size <= MAX_ENTRIES) break;
    cached.delete(id);
    bytes -= entry.blob.size;
  }
}

async function thumbnail(blob: Blob, signal: AbortSignal): Promise<Preview> {
  const original = { blob, scaled: false };
  if (!/^image\/(png|jpeg)$/i.test(blob.type) || blob.size < 64 * 1024
    || typeof createImageBitmap !== "function" || typeof OffscreenCanvas === "undefined") return original;
  try {
    if (blob.type === "image/png") {
      const header = await blob.slice(0, 65536).text();
      if (!header.includes("IDAT") || header.includes("acTL")) return original;
    }
    if (signal.aborted) return original;
    const image = await createImageBitmap(blob);
    try {
      const scale = 560 / Math.max(image.width, image.height);
      if (scale >= 1 || signal.aborted) return original;
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(image.width * scale)), Math.max(1, Math.round(image.height * scale)));
      const context = canvas.getContext("2d");
      if (!context) return original;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const small = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
      return small.size < blob.size ? { blob: small, scaled: true } : original;
    } finally {
      image.close();
    }
  } catch {
    return original;
  }
}

function pump() {
  while (waiting.size && active < MAX_PARALLEL) {
    let next: Job | undefined;
    for (const job of waiting) {
      if (!next || next.priority < job.priority) next = job;
      if (next.priority === 2) break;
    }
    if (!next || (!next.priority && active >= MAX_BACKGROUND)) return;
    waiting.delete(next);
    active++;
    next.start();
  }
}

function enqueue(key: string, read: Read, versioned: boolean, priority: number): Job {
  const controller = new AbortController();
  const { signal } = controller;
  const { promise, resolve, reject } = Promise.withResolvers<Preview>();
  const job: Job = {
    controller, consumers: 0, priority, result: promise,
    start() {
      void read(signal).then(blob => {
        signal.throwIfAborted();
        return thumbnail(blob, signal);
      }).then(preview => {
        if (versioned && !signal.aborted) remember(key, preview);
        resolve(preview);
      }, reject).finally(() => {
        active--;
        if (pending.get(key) === job) pending.delete(key);
        pump();
      });
    },
  };
  signal.addEventListener("abort", () => {
    if (waiting.delete(job)) reject(signal.reason);
    pending.delete(key);
  }, { once: true });
  pending.set(key, job);
  waiting.add(job);
  return job;
}

function priorityFor(element?: Element) {
  const pane = element?.closest("[data-thread-scroll]");
  if (!pane || !element) return 1;
  const rect = element.getBoundingClientRect();
  const bounds = pane.getBoundingClientRect();
  if (rect.top >= bounds.bottom || rect.bottom <= bounds.top) return 0;
  return pane.closest("[data-session-surface-id]")?.contains(element.ownerDocument.activeElement) ? 2 : 1;
}

export async function workspaceImagePreview(client: OpenworkServerClient, workspaceId: string, sessionId: string | undefined,
  file: OpenTarget, signal: AbortSignal, element?: Element) {
  signal.throwIfAborted();
  if (!clients.has(client)) clients.set(client, ++nextClient);
  const key = JSON.stringify([clients.get(client), workspaceId, sessionId, file.fileScope, file.value, file.resolvedPath,
    file.computerRevision, file.updatedAt, file.size]);
  const read = async (signal: AbortSignal) => {
    const result = await client.downloadWorkspaceFile(workspaceId, file.value, { sessionId, fileScope: file.fileScope, signal });
    signal.throwIfAborted();
    const extension = file.value.split(".").pop()?.toLowerCase();
    const fallback = extension && /^(png|gif|webp|avif|jpe?g)$/.test(extension)
      ? `image/${extension === "jpg" ? "jpeg" : extension}` : "";
    return new Blob([result.data], { type: result.contentType && result.contentType !== "application/octet-stream" ? result.contentType : fallback });
  };
  let preview = cached.get(key);
  if (preview) {
    cached.delete(key);
    cached.set(key, preview);
  } else {
    const priority = priorityFor(element);
    const job = pending.get(key) ?? enqueue(key, read, Number.isFinite(file.updatedAt) && Number.isFinite(file.size), priority);
    job.priority = Math.max(job.priority, priority);
    job.consumers++;
    const cancel = () => {
      if (--job.consumers === 0) job.controller.abort();
    };
    signal.addEventListener("abort", cancel, { once: true });
    pump();
    try {
      preview = await job.result;
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
  const url = URL.createObjectURL(preview.blob);
  let released = false;
  return {
    url,
    release() {
      if (!released) URL.revokeObjectURL(url);
      released = true;
    },
    loadOriginal: preview.scaled ? read : undefined,
  };
}
