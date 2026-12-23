import { fileURLToPath } from "node:url"
import { build } from "esbuild"

await build({
  absWorkingDir: fileURLToPath(new URL("..", import.meta.url)),
  entryPoints: ["src/server.ts"],
  bundle: true,
  splitting: true,
  platform: "node",
  format: "esm",
  target: "node22",
  outdir: process.argv[2] ?? "dist",
  external: ["@hono/node-server", "@modelcontextprotocol/client", "hono", "zod", "@openwork-ee/headless-computer", "@earendil-works/*"],
  logLevel: "info",
})
