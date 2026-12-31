import { readFile } from "node:fs/promises"
import { delimiter, resolve } from "node:path"

// The SDK's import checks up to 500 IDs per query. Workerd limits SQLite to
// 100 parameters. Use the SDK's own database batcher for this lookup too.
const historyLookup = {
  name: "workerd-history-lookup",
  setup(builder) {
    builder.onLoad({ filter: /[\\/]@opencode[\\/]core[\\/]dist[\\/]session[\\/]transfer\.js$/ }, async ({ path }) => {
      const source = await readFile(path, "utf8")
      const lookup = "for (const batch of batches(messageIDs))"
      if (!source.includes(lookup)) return
      return {
        contents: 'import { batches as messageIdBatches } from "../database/batch.js"\n' +
          source.replace(lookup, "for (const batch of messageIdBatches(messageIDs, 1))"),
      }
    })
  },
}

export async function buildChatWorker(outfile, { minify = false, plugins = [] } = {}) {
  const { build } = await import("esbuild")
  await build({
    entryPoints: [resolve(import.meta.dirname, "worker.mjs")], outfile, bundle: true, minify,
    nodePaths: process.env.NODE_PATH?.split(delimiter).filter(Boolean),
    conditions: ["workerd", "browser"], mainFields: ["module", "main"], platform: "node", format: "esm", external: ["cloudflare:*"],
    plugins: [historyLookup, ...plugins],
  })
}
