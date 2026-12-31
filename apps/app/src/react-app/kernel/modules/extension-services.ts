import {
  CHANNEL_FRAME_LIMIT, CHANNEL_FRAME_TYPE, channelRequest, serviceInvocation, type ChannelRequest, type ExtensionPin, type OpenChannel,
} from "@openwork/types/extensions";
import { z } from "zod";
import { openLocalPreview, type LocalPreview } from "./local-preview";
import { invokeLocalBackend, openLocalBackend, type LocalBackend } from "./local-backend";

type Scope = {
  localPreview?: LocalPreview;
  localBackends?: readonly LocalBackend[];
  memberId: string;
  permissions: string[];
  resolve: (id: string) => ExtensionPin | undefined;
  signal: AbortSignal;
  frames: (query: URLSearchParams, signal: AbortSignal) => Promise<Response>;
  send: (body: string, signal: AbortSignal, path: "/channel" | "/service") => Promise<Response>;
};

const unavailable = () => new Error("Extension access changed. Refresh OpenWork to check your access.");
const uncertain = () => new Error("Connection interrupted. Check the result before trying again.");
const opened = z.strictObject({ id: z.uuidv4() });
const ack = z.strictObject({ ok: z.literal(true) });

async function checked(response: Response) {
  if (response.ok) return response;
  if ([401, 403, 404].includes(response.status)) throw unavailable();
  if (response.status === 409) throw new Error("The release changed or this request has already run. Refresh and check before retrying.");
  throw uncertain();
}

export async function* frameReader(response: Response, signal: AbortSignal) {
  if (!response.body || response.headers.get("content-type")?.split(";")[0] !== CHANNEL_FRAME_TYPE) throw uncertain();
  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener("abort", cancel, { once: true });
  let header = true;
  let buffer = new Uint8Array(4);
  let offset = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      if (done) throw uncertain();
      let pos = 0;
      while (pos < value.length) {
        signal.throwIfAborted();
        const n = Math.min(value.length - pos, buffer.length - offset);
        buffer.set(value.subarray(pos, pos + n), offset);
        pos += n;
        offset += n;
        if (offset < buffer.length) continue;
        if (header) {
          const size = new DataView(buffer.buffer).getUint32(0);
          if (size > CHANNEL_FRAME_LIMIT) throw uncertain();
          if (!size) return;
          buffer = new Uint8Array(size);
        } else {
          yield buffer;
          buffer = new Uint8Array(4);
        }
        offset = 0;
        header = !header;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
}

export function servicePeers({ memberId, permissions, resolve, signal, send, frames, localPreview, localBackends = [] }: Scope) {
  const peers: Record<string, Record<string, unknown>> = {};
  const local = (id: string) => {
    const matches = localBackends.filter(route => route.providerId === id);
    if (matches.length > 1) throw unavailable();
    return matches[0];
  };
  function endpoint(id: string) {
    const pin = resolve(id);
    if (!pin || signal.aborted) throw unavailable();
    return { memberId, provider: { id, revision: pin.revision, digest: pin.digest } };
  }

  for (const key of permissions) {
    const [kind, id, name] = key.split(".");
    if (kind !== "service") continue;
    const service = peers["openwork:service/" + id] ??= {};
    service[name] = async (input: unknown, options?: { signal?: AbortSignal; request?: string }) => {
      const request = options?.request ?? crypto.randomUUID();
      const body = serviceInvocation.parse({ ...endpoint(id), name, input, request });
      const active = options?.signal ? AbortSignal.any([signal, options.signal]) : signal;
      active.throwIfAborted();
      const localBackend = local(id);
      if (localBackend) {
        return invokeLocalBackend(localBackend, body.provider, name, body.input, body.request, active, () => {
          const live = resolve(id);
          return live?.revision === body.provider.revision && live.digest === body.provider.digest && permissions.includes(key);
        });
      }
      const response = await checked(await send(JSON.stringify(body), active, "/service"));
      const data: unknown = await response.json();
      active.throwIfAborted();
      endpoint(id);
      if (!data || typeof data !== "object" || !Object.hasOwn(data, "result") || !("result" in data)) throw uncertain();
      return data.result;
    };
  }

  const openChannel: OpenChannel = async (target, options) => {
    const mode = options?.mode ?? "watch";
    const [provider, channel] = target.split(".");
    if (!permissions.includes("channel." + target + ".watch") ||
      (mode === "control" && !permissions.includes("channel." + target + ".control"))) throw unavailable();
    const context = { ...endpoint(provider), channel, mode };
    const controller = new AbortController();
    const active = AbortSignal.any([controller.signal, signal, ...(options?.signal ? [options.signal] : [])]);
    const localBackend = local(provider);
    if (localBackend) {
      return openLocalBackend(localBackend, context.provider, channel, mode, active, () => {
        const live = resolve(provider);
        return live?.revision === context.provider.revision && live.digest === context.provider.digest &&
          permissions.includes("channel." + target + ".watch") &&
          (mode !== "control" || permissions.includes("channel." + target + ".control"));
      });
    }
    if (localPreview && target === localPreview.target) {
      const request = channelRequest.parse({ ...context, operation: { op: "open" } });
      return openLocalPreview(localPreview, request, active, () => {
        const live = resolve(provider);
        return live?.id === provider && live.digest === context.provider.digest && live.revision === context.provider.revision &&
          permissions.includes("channel." + target + ".watch");
      });
    }
    const exchange = async (operation: ChannelRequest["operation"], request = active) => {
      request.throwIfAborted();
      endpoint(provider);
      const body = channelRequest.parse({ ...context, operation });
      const response = await checked(await send(JSON.stringify(body), request, "/channel"));
      request.throwIfAborted();
      endpoint(provider);
      return response;
    };
    const { id } = opened.parse(await (await exchange({ op: "open" })).json());
    active.throwIfAborted();
    const query = new URLSearchParams({
      provider, revision: String(context.provider.revision), digest: context.provider.digest, channel, mode, id,
    });
    let stream: ReturnType<typeof frameReader> | undefined;
    let reading = false;
    let queued = 0;
    let sequence = 0;
    let tail = Promise.resolve();
    const close = () => controller.abort();
    active.addEventListener("abort", () => {
      if (!signal.aborted) void exchange({ op: "close", id }, signal).catch(() => {});
    }, { once: true });
    return Object.freeze({
      mode, signal: active, close,
      async next() {
        if (reading) throw new Error("Wait for the current read to finish.");
        reading = true;
        try {
          for (;;) {
            active.throwIfAborted();
            endpoint(provider);
            stream ??= frameReader(await checked(await frames(query, active)), active);
            const next = await stream.next();
            active.throwIfAborted();
            endpoint(provider);
            if (!next.done) return next.value;
            stream = undefined;
          }
        } catch (error) {
          close();
          throw error;
        } finally {
          reading = false;
        }
      },
      async send(input: Record<string, unknown>) {
        if (mode !== "control") throw new Error("Request control before sending input.");
        if (queued >= 16) throw new Error("Wait for input to catch up.");
        const data = structuredClone(input);
        queued++;
        const work = tail.then(async () => {
          const response = await exchange({ op: "send", id, sequence: ++sequence, input: data });
          ack.parse(await response.json());
          active.throwIfAborted();
        });
        tail = work.catch(close);
        return work.finally(() => { queued--; });
      },
    });
  };
  if (permissions.some(key => key.startsWith("channel."))) peers["openwork:channels"] = { openChannel };
  for (const peer of Object.values(peers)) Object.freeze(peer);
  return Object.freeze(peers);
}
