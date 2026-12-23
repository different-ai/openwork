import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

const healthPaths = new Set(["/health", "/api/health", "/ready", "/api/ready"]);

function json(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

function boundedInt(params, name, fallback, min, max) {
  const value = Number(params.get(name) ?? fallback);
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : fallback;
}

export function createStubServer({ backendName }) {
  return createServer(async (req, res) => {
    try {
      const { pathname, searchParams } = new URL(req.url, "http://stub.invalid");
      if (req.method === "GET" && healthPaths.has(pathname)) {
        return json(res, 200, { ok: true, backend: backendName });
      }
      if (req.method === "GET" && pathname === "/whoami") {
        return json(res, 200, {
          backend: backendName,
          host: req.headers.host,
          path: req.url,
          xForwardedFor: req.headers["x-forwarded-for"] ?? null,
          xForwardedProto: req.headers["x-forwarded-proto"] ?? null,
          xForwardedHost: req.headers["x-forwarded-host"] ?? null,
        });
      }
      if (req.method === "POST" && pathname === "/upload") {
        const hash = createHash("sha256");
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          hash.update(chunk);
        }
        return json(res, 200, { backend: backendName, bytes, sha256: hash.digest("hex") });
      }
      if (req.method === "GET" && pathname === "/sse") {
        const events = boundedInt(searchParams, "events", 6, 1, 60);
        const intervalMs = boundedInt(searchParams, "intervalMs", 3500, 10, 5000);
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
          "x-accel-buffering": "no",
        });
        res.flushHeaders();
        let seq = 0;
        const timer = setInterval(() => {
          seq += 1;
          res.write(`id: ${seq}\nevent: tick\ndata: ${JSON.stringify({ backend: backendName, seq, ts: Date.now() })}\n\n`);
          if (seq === events) {
            clearInterval(timer);
            res.end();
          }
        }, intervalMs);
        res.once("close", () => clearInterval(timer));
        return;
      }
      json(res, 404, { ok: false });
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) res.destroy(error);
      else json(res, 400, { ok: false });
    }
  });
}

function isMainModule(argvPath) {
  if (!argvPath) return false;
  try {
    // Node resolves the module URL, but argv can still point at a ConfigMap symlink.
    return realpathSync(argvPath) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule(process.argv[1])) {
  const { BACKEND_NAME = "stub", PORT = "8080" } = process.env;
  const server = createStubServer({ backendName: BACKEND_NAME });
  server.listen(Number(PORT), "0.0.0.0", () => {
    console.log(`Listening on port ${server.address().port}`);
  });
}
