import { connect } from "./client.mjs"
import { stdin, stdout, stderr, argv, env } from "node:process"

const [command, action, request] = argv.slice(2)
try {
  if (!env.OPENWORK_MODULE_ORIGIN || !env.OPENWORK_MODULE_CREDENTIAL) {
    throw new Error("Set OPENWORK_MODULE_ORIGIN and OPENWORK_MODULE_CREDENTIAL.")
  }
  const client = connect(env.OPENWORK_MODULE_ORIGIN, env.OPENWORK_MODULE_CREDENTIAL)
  if (command === "actions") stdout.write(JSON.stringify(await client.discover()) + "\n")
  else if ((command === "call" || command === "watch") && action) {
    let raw = ""
    for await (const chunk of stdin.setEncoding("utf8")) {
      raw += chunk
      if (raw.length > 1_048_576) throw new Error("Request too large.")
    }
    const input = JSON.parse(raw || "{}")
    if (command === "watch") {
      let cursor = input.cursor ?? 0, first = true
      client.follow(action, input, page => {
        if (first || page.cursor !== cursor) stdout.write(JSON.stringify(page) + "\n")
        cursor = page.cursor
        first = false
      }, report, { cursor })
    } else stdout.write(JSON.stringify(await client.call(action, input, { request })) + "\n")
  } else throw new Error("Use actions, watch <operation@version> or call <operation@version> [request-id] with JSON on stdin.")
} catch (error) { report(error) }

function report(error) {
  stderr.write(JSON.stringify({ code: error.code ?? "unavailable", message: error.message }) + "\n")
  process.exitCode = 1
}
