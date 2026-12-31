import { CHANNEL_FRAME_LIMIT, type Channel } from "@openwork/types/extensions";
import { z } from "zod";

const pin = z.strictObject({ id: z.string(), revision: z.int().positive(), digest: z.string().regex(/^[a-f0-9]{64}$/) });
const handleSchema = z.strictObject({ handle: z.uuidv4() });
const ack = z.strictObject({ ok: z.literal(true) });
const answer = z.union([z.strictObject({ id: z.uuidv4(), result: z.unknown() }), z.strictObject({ id: z.uuidv4(), error: z.literal("unavailable") })]);
export type LocalBackend = {
  providerId: string;
  connect: (provider: z.infer<typeof pin>, signal: AbortSignal) => Promise<MessagePort>;
};

async function connect(route: LocalBackend, raw: z.infer<typeof pin>, signal: AbortSignal, current: () => boolean) {
  const provider = pin.parse(raw);
  const fail = () => new Error("Local service unavailable.");
  if (provider.id !== route.providerId || !current()) throw fail();
  signal.throwIfAborted();
  const port = await route.connect(provider, signal);
  const life = new AbortController();
  const active = AbortSignal.any([signal, life.signal]);
  const pending = new Map<string, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const close = () => life.abort();
  const dispose = () => { for (const entry of pending.values()) entry.reject(fail()); pending.clear(); port.close(); };
  if (active.aborted || !current()) { dispose(); throw fail(); }
  active.addEventListener("abort", dispose, { once: true });
  port.addEventListener("close", close);
  port.onmessageerror = close;
  port.onmessage = event => {
    const parsed = answer.safeParse(event.data);
    if (!parsed.success) return close();
    const item = pending.get(parsed.data.id);
    if (!item) return close();
    pending.delete(parsed.data.id);
    if ("error" in parsed.data) item.reject(fail());
    else item.resolve(parsed.data.result);
  };
  async function call(message: Record<string, unknown>) {
    if (active.aborted || !current() || pending.size >= 32) { close(); throw fail(); }
    const id = crypto.randomUUID();
    const timeout = setTimeout(close, 20_000);
    try {
      const result = await new Promise<unknown>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        port.postMessage({ ...message, id });
      });
      if (active.aborted || !current()) throw fail();
      return result;
    } catch (error) { close(); throw error; }
    finally { clearTimeout(timeout); }
  }
  return { call, close, active };
}

export async function invokeLocalBackend(route: LocalBackend, provider: z.infer<typeof pin>, name: string, input: unknown, requestId: string,
  signal: AbortSignal, current: () => boolean) {
  const connection = await connect(route, provider, signal, current);
  try { return await connection.call({ op: "invoke", name, input, requestId }); }
  finally { connection.close(); }
}

export async function openLocalBackend(route: LocalBackend, provider: z.infer<typeof pin>, channel: string, mode: "watch" | "control",
  signal: AbortSignal, current: () => boolean): Promise<Channel> {
  const connection = await connect(route, provider, signal, current);
  let handle: string;
  try { handle = handleSchema.parse(await connection.call({ op: "open", channel, mode })).handle; }
  catch (error) { connection.close(); throw error; }
  let reading = false, queued = 0, tail = Promise.resolve();
  return Object.freeze({
    mode, signal: connection.active, close: connection.close,
    async next() {
      if (reading) throw new Error("Wait for the current read to finish.");
      reading = true;
      try {
        const result = await connection.call({ op: "next", handle });
        if (!(result instanceof Uint8Array) || !result.length || result.length > CHANNEL_FRAME_LIMIT) throw new Error("Local service unavailable.");
        return result;
      } catch (error) { connection.close(); throw error; }
      finally { reading = false; }
    },
    async send(input: Record<string, unknown>) {
      if (mode !== "control") throw new Error("Request control before sending input.");
      if (queued >= 16) throw new Error("Wait for input to catch up.");
      const data = structuredClone(input);
      queued++;
      const work = tail.then(async () => { ack.parse(await connection.call({ op: "send", handle, input: data })); });
      tail = work.catch(connection.close);
      return work.finally(() => { queued--; });
    },
  });
}
