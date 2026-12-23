import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { resolve, extname, sep } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const types = {
  ".html": "text/html",
  ".js": "application/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};
const directory = "/synthetic/thread-switch";
const workspace = { id: "ws_bench", name: "Bench", path: directory, preset: "starter", workspaceType: "local" };
const epoch = Date.UTC(2026, 0, 1);
const model = { providerID: "synthetic", modelID: "local" };
const idFor = (key, i) => `msg_${key}_${String(i).padStart(5, "0")}`;

function message(key, i) {
  const id = idFor(key, i);
  const sessionID = `ses_${key}`;
  const created = epoch + i * 1000;
  const info = { id, sessionID, time: { created }, agent: "build" };
  if (i % 2) {
    Object.assign(info, { role: "user", model });
  } else {
    Object.assign(info, {
      role: "assistant",
      parentID: idFor(key, i - 1),
      ...model,
      mode: "build",
      path: { cwd: directory, root: directory },
      cost: 0,
      finish: "stop",
      tokens: { input: 10, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
      time: { created, completed: created + 500 },
    });
  }
  let text = `${key} message ${String(i).padStart(3, "0")}`;
  if (key === "M" && i % 4 === 0)
    text += "\n\n- **Completed**\n- [Reference](https://example.invalid)\n- Verify `result`";
  if ((key === "L" && i === 300) || (key === "H" && i % 10 === 0))
    text += "\n\n```diff\n" + "- old line\n+ new line\n".repeat(80) + "```";
  return { info, parts: [{ id: `prt_${id}`, sessionID, messageID: id, type: "text", text }] };
}

export async function startFixtures({ dist }) {
  const delays = new Map();
  const stats = [];
  const counts = { M: 100, S: 20, L: 1000, E: 0, H: 100, XL: 5000 };
  for (let i = 1; i <= 15; i++) counts["C" + String(i).padStart(2, "0")] = 20;
  const sessions = Object.keys(counts).map((key, index) => ({
    id: `ses_${key}`,
    title: `Fixture ${key}`,
    slug: `fixture-${key}`,
    projectID: "global",
    directory,
    time: { created: epoch - index * 1000, updated: epoch + 10_000_000 - index * 1000 },
    version: "1.0.0",
  }));
  const messages = new Map();
  const listeners = new Set();
  const active = new Map();

  function transcript(key) {
    const list = messages.get(key) ?? [];
    while (list.length < counts[key]) list.push(message(key, list.length + 1));
    messages.set(key, list);
    return list;
  }

  function emit(type, properties) {
    const event = "data: " + JSON.stringify({ type, properties }) + "\n\n";
    for (const response of listeners) response.write(event);
  }

  // One synthetic exchange per session, with 10 deltas/s and one tool update.
  async function stream(keys, durationMs) {
    if (!listeners.size) throw new Error("Wait for the workspace event stream before starting output.");
    const replies = keys.map((key) => {
      const sessionID = "ses_" + key;
      active.set(sessionID, { type: "busy" });
      emit("session.status", { sessionID, status: active.get(sessionID) });
      counts[key] += 2;
      const [prompt, reply] = transcript(key).slice(-2);
      reply.info.time.created = Date.now();
      prompt.info.time.created = reply.info.time.created - 1;
      delete reply.info.time.completed;
      delete reply.info.finish;
      for (const { info, parts } of [prompt, reply]) {
        emit("message.updated", { info });
        emit("message.part.updated", { part: parts[0] });
      }
      return reply;
    });
    const start = performance.now();
    const ticks = Math.floor(durationMs / 100);
    for (let i = 1; i <= ticks; i++) {
      await wait(Math.max(0, start + i * 100 - performance.now()));
      for (const { info, parts } of replies) {
        const { sessionID, id: messageID } = info;
        const delta = " token" + i;
        parts[0].text += delta;
        emit("message.part.delta", { sessionID, messageID, partID: parts[0].id, field: "text", delta });
        if (i === Math.ceil(ticks / 2)) {
          const part = {
            sessionID,
            messageID,
            id: "prt_tool_" + messageID,
            type: "tool",
            tool: "read",
            callID: "call_" + messageID,
            state: {
              status: "completed",
              input: { filePath: "sample.md" },
              output: "Example",
              title: "Read sample.md",
              metadata: {},
              time: { start: info.time.created, end: info.time.created + i * 100 },
            },
          };
          parts.push(part);
          emit("message.part.updated", { part });
        }
      }
    }
    for (const { info, parts } of replies) {
      const { sessionID } = info;
      info.time.completed = info.time.created + durationMs;
      info.finish = "stop";
      emit("message.part.updated", { part: parts[0] });
      emit("message.updated", { info });
      active.delete(sessionID);
      emit("session.status", { sessionID, status: { type: "idle" } });
      const session = sessions.find((entry) => entry.id === sessionID);
      session.time.updated = info.time.completed;
      emit("session.updated", { info: session });
    }
    return { ticks, listeners: listeners.size, elapsedMs: performance.now() - start };
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    const path = url.pathname;
    const isPage = req.headers["sec-fetch-dest"] === "document" || path === "/";
    if (isPage || path.startsWith("/assets/") || extname(path) in types) {
      const file = resolve(dist, isPage ? "index.html" : "." + path);
      if (!file.startsWith(resolve(dist) + sep)) return res.writeHead(404).end();
      try {
        const content = await readFile(file);
        res.writeHead(200, { "Content-Type": types[extname(file)] ?? "application/octet-stream" }).end(content);
      } catch {
        res.writeHead(404).end();
      }
      return;
    }
    const item = { url: req.url, start: performance.now() };
    stats.push(item);
    const send = (value, status = 200) => {
      const data = JSON.stringify(value);
      Object.assign(item, { status, bytes: Buffer.byteLength(data), end: performance.now() });
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" }).end(data);
    };
    if (path.endsWith("/event")) {
      res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
      listeners.add(res);
      res.once("close", () => listeners.delete(res));
      res.write(": connected\n\n");
      return;
    }
    if (path === "/experimental/engine-v2-preview/status")
      return send({
        enabled: false,
        running: false,
        chatRouting: false,
        mirroredProviderIds: [],
        skippedProviderIds: [],
        catalogModelIds: [],
      });
    if (path.endsWith("/disabled-providers")) return send({ ok: true, disabledProviders: [] });
    if (path === "/workspace/ws_bench/mcp") return send({ items: [] });
    if (path === "/disk-space") return send({ freeBytes: 1e11, totalBytes: 2e11, level: "ok" });
    if (path.endsWith("/default-model")) return send({ model: null, updatedAt: null });
    if (path === "/workspaces") return send({ items: [workspace], workspaces: [workspace], activeId: workspace.id });
    if (path.endsWith("/health")) return send({ healthy: true, ok: true, version: "1.0.0" });
    if (path.endsWith("/session-groups")) return send({ groups: [], assignments: {}, revision: 0 });
    if (path.endsWith("/session/status")) return send(Object.fromEntries(active));
    if (path.endsWith("/session")) return send(sessions);
    if (path.endsWith("/provider")) return send({ all: [], connected: [], default: {} });
    if (path.endsWith("/config/providers")) return send({ providers: [], default: {} });
    if (/\/(todo|command|agent|permission|question|children|diff|skill|lsp|formatter)$/.test(path)) return send([]);
    const match = path.match(/\/session\/ses_(\w+)(?:\/message(?:\/(\w+))?)?$/);
    if (match && Object.hasOwn(counts, match[1])) {
      const [, key, messageId] = match;
      const session = sessions.find((entry) => entry.id === "ses_" + key);
      if (!path.includes("/message")) return send(session);
      const list = transcript(key);
      const end = Number(url.searchParams.get("before") ?? list.length);
      const start = Math.max(0, end - Number(url.searchParams.get("limit") ?? end));
      const value = messageId ? list.find((entry) => entry.info.id === messageId) : list.slice(start, end);
      if (delays.has(key)) await wait(delays.get(key));
      if (start && !messageId) res.setHeader("X-Next-Cursor", String(start));
      return value ? send(value) : send({}, 404);
    }
    send({});
  });
  await new Promise((done, reject) => server.once("error", reject).listen(0, "127.0.0.1", done));
  const origin = "http://127.0.0.1:" + server.address().port;
  const seed = `if(location.origin === ${JSON.stringify(origin)}) {
    localStorage.setItem("openwork.server.urlOverride", location.origin);
    localStorage.setItem("openwork.server.token", "synthetic");
    localStorage.setItem("openwork.server.active", location.origin + "/opencode");
    localStorage.setItem("openwork.react.activeWorkspace", "ws_bench");
  }`;
  return {
    seed,
    origin,
    stats,
    stream,
    append(key, count) {
      counts[key] += count;
      sessions.find((entry) => entry.id === "ses_" + key).time.updated += count * 1000;
    },
    delay(key, ms) {
      delays.set(key, ms);
    },
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
