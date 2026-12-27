import { createExtensionBindings } from "@openwork/types/extension-points";
import { ApiError } from "./errors.js";
import { readBoundedBody } from "./free-auto/http.js";
import installed from "./mods/installed.js";
import type { ServerConfig, WorkspaceInfo } from "./types.js";

export type SessionHarness = Readonly<{
  version: 1;
  key: string;
  open: (workspace: Readonly<{ id: string; directory: string; signal: AbortSignal }>) =>
    (request: Request) => Promise<Response>;
}>;

const allowed = [
  /^(GET|HEAD) \/(?:event|global\/event|provider|config\/providers|agent|permission|question|session\/status)$/,
  /^(GET|HEAD|POST) \/session$/,
  /^(GET|HEAD|PATCH|DELETE) \/session\/ses_[\w-]+$/,
  /^(GET|HEAD) \/session\/ses_[\w-]+\/(?:message(?:\/msg_[\w-]+)?|children|todo|diff)$/,
  /^POST \/session\/ses_[\w-]+\/(?:message|prompt_async|abort)$/,
];

const unavailable = () => new ApiError(503, "session_harness_unavailable", "The selected session harness is unavailable.");
const reject = () => Response.json({ code: "session_operation_unsupported" }, { status: 404 });
const origin = "https://harness.invalid";

export function configuredHarnesses(extra?: readonly SessionHarness[]) {
  return installed.get("session.harness", extra);
}

export async function readSessionBody(request: Request, signal: AbortSignal) {
  try {
    return await readBoundedBody(request.body, 2 * 1024 ** 2, signal);
  } catch {
    signal.throwIfAborted();
    throw new ApiError(413, "session_input_too_large", "Session input must be at most 2 MiB.");
  }
}

async function handleRequest(handle: ReturnType<SessionHarness["open"]>, input: Request) {
  const { signal } = input;
  signal.throwIfAborted();
  const stopped = Promise.withResolvers<never>();
  const abort = () => stopped.reject(unavailable());
  signal.addEventListener("abort", abort, { once: true });
  try {
    const pending = handle(input).then(reply => {
      if (signal.aborted) void reply?.body?.cancel().catch(() => undefined);
      return reply;
    });
    return await Promise.race([stopped.promise, pending]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export function createSessionTransport(config: ServerConfig) {
  const sources = configuredHarnesses(config.sessionHarnesses);
  if (!sources.length) return;
  if (sources.length !== 1 || config.opencodeBaseUrl || config.workspaces.some(w => w.baseUrl) || config.resumeInterruptedTasks) {
    throw new Error("Select one session harness without another engine or native task recovery");
  }
  const bindings = createExtensionBindings<SessionHarness["open"]>(
    { id: "session.harness", version: 1, kind: "service" },
    sources.map(({ version, key, open }) => ({ version, key, value: open })),
  );
  const factory = bindings.get(sources[0].key);
  if (typeof factory !== "function") throw new Error("Invalid session.harness factory");
  const open = factory;
  const lifetime = new AbortController();
  const clients = new Map<string, { directory: string; handle: ReturnType<SessionHarness["open"]> }>();
  async function dispatch(workspace: WorkspaceInfo, directory: string, path: string, search: string, request: Request) {
    if (lifetime.signal.aborted) throw unavailable();
    const method = request.method;
    if (!allowed.some(pattern => pattern.test(`${method} ${path}`))) return reject();
    if (config.readOnly && !["GET", "HEAD"].includes(method)) throw new ApiError(403, "read_only", "This server is read-only.");
    const signal = AbortSignal.any([request.signal, lifetime.signal]);
    signal.throwIfAborted();
    const target = new URL(path, origin);
    for (const [name, value] of new URLSearchParams(search)) {
      if (["limit", "before", "start", "roots", "search", "messageID"].includes(name)) target.searchParams.set(name, value);
    }
    const bytes = request.body ? await readSessionBody(request, signal) : null;
    const scope = config.workspaces.filter(w => w.id === workspace.id);
    if (scope.length !== 1 || scope[0].path !== workspace.path || scope[0].baseUrl || !directory) throw unavailable();
    signal.throwIfAborted();
    const input = new Request(target, { method, signal, body: bytes, headers: bytes ? { "content-type": "application/json" } : {} });
    try {
      let entry = clients.get(workspace.id);
      if (!entry) {
        const handle = open(Object.freeze({ id: workspace.id, directory, signal: lifetime.signal }));
        if (typeof handle !== "function") throw unavailable();
        entry = { directory, handle };
        clients.set(workspace.id, entry);
      }
      if (entry.directory !== directory) throw unavailable();
      const reply = await handleRequest(entry.handle, input);
      if (signal.aborted || !(reply instanceof Response) || (reply.status >= 300 && reply.status < 400)) {
        void reply?.body?.cancel().catch(() => undefined);
        throw unavailable();
      }
      const events = path === "/event" || path === "/global/event";
      const type = events && reply.ok ? "text/event-stream" : "application/json";
      if (reply.body && reply.headers.get("content-type")?.split(";")[0].trim() !== type) {
        void reply.body.cancel().catch(() => undefined);
        throw unavailable();
      }
      return new Response(reply.body, { status: reply.status, headers: { "content-type": type, "cache-control": "no-store" } });
    } catch {
      signal.throwIfAborted();
      throw unavailable();
    }
  }

  return Object.freeze({
    origin, dispatch,
    stop() { lifetime.abort(); clients.clear(); },
  });
}
