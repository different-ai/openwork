import { connect } from "./client.mjs"
import { stdin, stdout, stderr, argv, env } from "node:process"

const [command, action, request] = argv.slice(2)
try {
  if (!env.OPENWORK_MODULE_ORIGIN || !env.OPENWORK_MODULE_CREDENTIAL) {
    throw new Error("Set OPENWORK_MODULE_ORIGIN and OPENWORK_MODULE_CREDENTIAL.")
  }
  const client = connect(env.OPENWORK_MODULE_ORIGIN, env.OPENWORK_MODULE_CREDENTIAL)
  if (command === "actions") stdout.write(JSON.stringify(await client.discover()) + "\n")
  else if (command === "call" && action) {
    let raw = ""
    for await (const chunk of stdin.setEncoding("utf8")) {
      raw += chunk
      if (raw.length > 1_048_576) throw new Error("Request too large.")
    }
    stdout.write(JSON.stringify(await client.call(action, JSON.parse(raw || "{}"), { request })) + "\n")
  } else throw new Error("Use actions or call <operation@version> [request-id] with JSON on stdin.")
} catch (error) {
  stderr.write(JSON.stringify({ code: error.code ?? "unavailable", message: error.message }) + "\n")
  process.exitCode = 1
}
