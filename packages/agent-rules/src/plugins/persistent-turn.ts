import { responseEvents } from "./persistent-turn-events.js";
import { clientRequestId, completed, invalidResponse, maxBytes, model, nextRequest, record, rememberCalls, type Item } from "./persistent-turn-wire.js";

type Terminal = "complete" | "expired" | "cancelled" | "failed";
type State = "new" | "active" | "waiting" | Terminal;
export type PersistentTurnStatus = { state: State; deadline?: number };
export type PersistentTurn = ReturnType<typeof createPersistentTurn>;

const cancelled = () => new DOMException("Persistent request cancelled.", "AbortError");
const expired = () => new Error("Persistent reasoning deadline exceeded. Start a new turn.");

function overTime(value: Item) {
  return (record(value.incomplete_details) && value.incomplete_details.reason === "reasoning_deadline_exceeded") ||
    (record(value.error) && value.error.code === "reasoning_deadline_exceeded");
}

function json(bytes: Uint8Array): Item {
  try {
    const data: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    if (record(data)) return data;
  } catch {}
  throw invalidResponse();
}

type Options = {
  now?: () => number;
  signal?: AbortSignal;
  gatewayModel?: string;
  onDeadline?: (deadline: number, state: "active" | "waiting") => void;
};

export function createPersistentTurn({ now = Date.now, signal, gatewayModel, onDeadline }: Options = {}) {
  let state: State = "new";
  let deadline: number | undefined;
  let providerDeadline: number | undefined;
  let history: Item[] = [];
  let waiting = new Map<string, string>();
  let signature: string | undefined;
  const calls = new Set<string>();
  const responses = new Set<string>();
  const requests = new Set<AbortSignal>();
  let interrupt: (() => void) | undefined;

  function release() {
    for (const request of requests) request.removeEventListener("abort", dispose);
    requests.clear();
    interrupt = undefined;
  }

  function finish(result: Terminal) {
    state = result;
    release();
    signal?.removeEventListener("abort", dispose);
    history = [];
    waiting.clear();
    signature = undefined;
    calls.clear();
    responses.clear();
  }

  function dispose() {
    if (state !== "new" && state !== "active" && state !== "waiting") return;
    const abort = interrupt;
    finish("cancelled");
    abort?.();
  }

  function listen(request: AbortSignal) {
    if (request.aborted) {
      dispose();
      throw cancelled();
    }
    requests.add(request);
    request.addEventListener("abort", dispose, { once: true });
  }

  function status(): PersistentTurnStatus {
    if (state === "waiting" && deadline !== undefined && now() >= deadline) finish("expired");
    return deadline === undefined ? { state } : { state, deadline };
  }

  function prepare(body: Item, request: AbortSignal): Item {
    const current = status().state;
    if (current === "expired") throw expired();
    if (current === "cancelled") throw cancelled();
    if (current !== "new" && current !== "waiting") throw new Error("Persistent turn is active or already closed.");
    const next = nextRequest(body, history, waiting, signature);
    listen(request);
    const start = now();
    if (deadline !== undefined && start >= deadline) {
      finish("expired");
      throw expired();
    }
    deadline ??= start + 86_400_000;
    if (current === "new") rememberCalls(next.history, calls);
    history = next.history;
    signature = next.signature;
    state = "active";
    onDeadline?.(deadline, state);
    return next.request;
  }

  function accept(response: Item, clientEvents = false) {
    if (state !== "active" || deadline === undefined) throw cancelled();
    if (response.model !== undefined && response.model !== model && response.model !== gatewayModel) throw invalidResponse();
    if (overTime(response) || response.status === "cancelled" || response.status === "failed" ||
        response.status === "incomplete" || response.error) {
      finish(overTime(response) ? "expired" : response.status === "cancelled" ? "cancelled" : "failed");
      if (clientEvents || (Array.isArray(response.output) && response.output.some(entry => record(entry) && clientRequestId(entry)))) {
        throw invalidResponse();
      }
      return;
    }
    if (response.status !== "completed") throw invalidResponse();
    if (response.id !== undefined) {
      if (typeof response.id !== "string" || !response.id || responses.has(response.id)) throw invalidResponse();
      responses.add(response.id);
    }
    const step = completed(response, providerDeadline, calls);
    providerDeadline = step.deadline;
    if (providerDeadline !== undefined) deadline = Math.min(deadline, providerDeadline);
    if (!step.pending.size) {
      if (clientEvents) throw invalidResponse();
      return finish("complete");
    }
    if (now() >= deadline) {
      finish("expired");
      throw expired();
    }
    waiting = step.pending;
    history = history.concat(step.output);
    state = "waiting";
    onDeadline?.(deadline, state);
    release();
  }

  async function observe(response: Response, request: AbortSignal): Promise<Response> {
    if (state === "active" && !interrupt && !request.aborted && !response.ok && !response.body) {
      finish("failed");
      return response;
    }
    if (state !== "active" || interrupt || request.aborted || !response.body || response.bodyUsed || response.body.locked) {
      if (!response.body?.locked) void response.body?.cancel().catch(() => {});
      if (request.aborted && state === "active" && !interrupt) dispose();
      if (state === "cancelled") throw cancelled();
      if (state === "active" && !interrupt) finish("failed");
      throw invalidResponse();
    }
    listen(request);
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => {}); };
    const failure = () => {
      if (state === "cancelled") return cancelled();
      if (state === "expired") return expired();
      finish("failed");
      cancel();
      return invalidResponse();
    };
    const init = { status: response.status, statusText: response.statusText, headers: response.headers };
    if (response.ok && /^text\/event-stream\s*(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
      const events = responseEvents(calls, responses, gatewayModel);
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          interrupt = () => {
            controller.error(cancelled());
            cancel();
          };
        },
        async pull(controller) {
          try {
            for (;;) {
              const chunk = await reader.read();
              if (state !== "active") return;
              const ready = events.feed(chunk.value);
              if (chunk.done) {
                accept(events.finish(), events.clientEvents);
                for (const part of [ready, ...events.tail]) if (part) controller.enqueue(encoder.encode(part));
                controller.close();
                return;
              }
              if (ready) {
                controller.enqueue(encoder.encode(ready));
                return;
              }
            }
          } catch {
            controller.error(failure());
          }
        },
        cancel() {
          interrupt = undefined;
          if (state === "active") dispose();
          cancel();
        },
      });
      return new Response(body, init);
    }

    interrupt = cancel;
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const chunk = await reader.read();
        if (state !== "active") throw cancelled();
        if (chunk.done) break;
        size += chunk.value.byteLength;
        if (size > maxBytes) throw invalidResponse();
        chunks.push(chunk.value);
      }
      const body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        body.set(chunk, offset);
        offset += chunk.byteLength;
      }
      if (response.ok) {
        accept(json(body));
      } else {
        let timeout = false;
        if (response.status === 400) {
          try { timeout = overTime(json(body)); } catch {}
        }
        finish(timeout ? "expired" : "failed");
      }
      return new Response(body, init);
    } catch {
      throw failure();
    }
  }

  if (signal?.aborted) dispose();
  else signal?.addEventListener("abort", dispose, { once: true });
  return { prepare, observe, dispose, status };
}
