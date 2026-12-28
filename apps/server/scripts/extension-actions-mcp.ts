import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { registerExtensionActionMcp } from "../src/extensions/action-mcp.js";
import { readJson } from "../src/free-auto/http.js";

const selections = z.array(z.strictObject({
  extensionId: z.string(), action: z.string(), argumentKeys: z.array(z.string()).optional(),
})).min(1).max(256);

function serverOrigin(input: string) {
  const url = new URL(input);
  const local = url.protocol === "http:" && ["127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!local && url.protocol !== "https:") || (input !== url.origin && input !== `${url.origin}/`)) {
    throw new Error("Expected a server origin");
  }
  return url.origin;
}

async function main() {
  const [address, allow, ...extra] = process.argv.slice(2);
  const token = process.env.OPENWORK_EXTENSION_CLIENT_TOKEN;
  if (!token || /\s/.test(token) || !address || !allow || extra.length) throw new Error("Invalid settings");
  const origin = serverOrigin(address);
  const actions = selections.parse(JSON.parse(allow));
  const server = new Server({ name: "openwork-extension-actions", version: "1.0.0" });
  const lifetime = new AbortController();
  registerExtensionActionMcp(server, {
    actions,
    async request(path, { method, body, signal }) {
      const deadline = AbortSignal.any([lifetime.signal, signal, AbortSignal.timeout(60_000)]);
      const response = await fetch(`${origin}${path}`, {
        method, body, signal: deadline, redirect: "error",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      });
      if (response.status !== 200 || !/^application\/json(?:;|$)/i.test(response.headers.get("content-type") ?? "")) {
        await response.body?.cancel();
        throw new Error("Action unavailable");
      }
      return readJson(response.body, method === "GET" ? 1024 * 1024 : 64 * 1024, deadline);
    },
  });
  server.onclose = () => lifetime.abort();
  process.stdin.once("end", () => {
    lifetime.abort();
    void server.close();
  });
  await server.connect(new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 256 * 1024 }));
}

try {
  await main();
} catch {
  process.stderr.write("Provide a server origin, a JSON action list and OPENWORK_EXTENSION_CLIENT_TOKEN.\n");
  process.exitCode = 1;
}
