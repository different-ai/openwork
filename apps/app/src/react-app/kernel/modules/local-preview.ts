import { CHANNEL_FRAME_LIMIT, type Channel, type ChannelRequest } from "@openwork/types/extensions";

export type LocalPreview = {
  target: `${string}.${string}`;
  connect: (request: ChannelRequest, signal: AbortSignal) => Promise<MessagePort>;
};

export async function openLocalPreview(route: LocalPreview, request: ChannelRequest, signal: AbortSignal, current: () => boolean): Promise<Channel> {
  const unavailable = () => new Error("Local preview unavailable.");
  if (request.channel !== "preview" || request.mode !== "watch" || request.operation.op !== "open" ||
    route.target !== `${request.provider.id}.${request.channel}` || !current()) throw unavailable();
  signal.throwIfAborted();
  const port = await route.connect(request, signal);
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  let pending: { resolve: (data: unknown) => void; reject: (reason: Error) => void } | undefined;
  const close = () => lifetime.abort();
  const dispose = () => {
    pending?.reject(unavailable());
    pending = undefined;
    port.close();
  };
  if (active.aborted) { dispose(); throw unavailable(); }
  active.addEventListener("abort", dispose, { once: true });
  port.addEventListener("close", close);
  port.onmessageerror = close;
  port.onmessage = event => {
    if (!pending) return close();
    pending.resolve(event.data);
    pending = undefined;
  };
  async function exchange(op: "open" | "next") {
    if (pending) throw new Error("Wait for the current read to finish.");
    const timer = setTimeout(close, 18_000);
    try {
      if (active.aborted || !current()) throw unavailable();
      const data = await new Promise<unknown>((resolve, reject) => {
        pending = { resolve, reject };
        port.postMessage(op);
      });
      if (active.aborted || !current()) throw unavailable();
      return data;
    } catch (error) {
      close();
      throw error;
    } finally { clearTimeout(timer); }
  }
  if (await exchange("open") !== "ready") { close(); throw unavailable(); }
  return Object.freeze({
    mode: "watch", signal: active, close,
    async send() { throw unavailable(); },
    async next() {
      const data = await exchange("next");
      if (!(data instanceof Uint8Array) || !data.length || data.length > CHANNEL_FRAME_LIMIT) { close(); throw unavailable(); }
      return data;
    },
  });
}
