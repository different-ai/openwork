import { once } from "node:events"
import { createServer } from "node:http"
import { createRequire } from "node:module"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { loadExtension } from "../../../packages/cli/src/extension-source.ts"

// Use the checkout's compiler and React version. Serve the actual release
// unchanged, with a small local host and no access to a signed-in session.
const host = fileURLToPath(new URL("../../../packages/module-host/", import.meta.url))
const { build } = createRequire(join(host, "package.json"))("esbuild")
const page = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Disco Room · Local preview</title>
<link rel="icon" href="data:,">
<style>
  body { margin: 0; height: 100dvh; display: flex; flex-direction: column; background: #111017;
         font: 13px system-ui; color: #d8d5e5; }
  aside { padding: 6px 12px; text-align: center; background: #201d29; }
  /* Match Desktop: the panel has a height, but the page inside it is an auto-sized block. */
  main { flex: 1; min-height: 0; position: relative; overflow: hidden; }
  main > [data-source-page] { min-height: 0; flex: 1; overflow-y: auto; }
  main:has(> button) { display: grid; }
  main > button { place-self: center; padding: 10px 16px; font: inherit; cursor: pointer; }
</style>
<aside>Local preview · Microphone and Cloud chat are off</aside>
<main></main>
<script type="module" src="/preview.mjs"></script>
</html>`

export async function preview() {
  const { release, digest } = await loadExtension(import.meta.dirname, "build")
  const browser = await build({
    entryPoints: [join(import.meta.dirname, "preview/browser.mjs")],
    nodePaths: [join(host, "node_modules")],
    bundle: true, format: "esm", write: false, external: ["./release.mjs"],
    define: { "process.env.NODE_ENV": '"production"' },
  })
  const files = new Map([
    ["/", ["text/html", page]],
    ["/preview.mjs", ["text/javascript", browser.outputFiles[0].text]],
    ["/release.mjs", ["text/javascript", release.client.code]],
  ])
  const server = createServer((request, response) => {
    const file = files.get(request.url)
    if (request.method !== "GET" || request.headers.host !== address || !file) {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {
      "Content-Type": `${file[0]}; charset=utf-8`,
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      "Permissions-Policy": "microphone=(), camera=(), display-capture=()",
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    })
    response.end(file[1])
  })
  server.listen(0, "127.0.0.1")
  await once(server, "listening")
  const address = `127.0.0.1:${server.address().port}`
  return { origin: `http://${address}`, digest, close: () => server.close() }
}

if (import.meta.main) {
  const { origin, digest } = await preview()
  console.log(`Disco Room: ${origin}\nRelease: ${digest}\nPress Ctrl+C to stop.`)
}
