import { connect } from "../../../../packages/module-host/client.mjs"

export async function drainRecordings(client) {
  const work = await client.call("intake.pending@1")
  const results = []
  for (const key of work) {
    results.push(await client.call("intake.index@1", { key }, { request: key }))
  }
  return results
}

if (import.meta.main) {
  const client = connect(process.env.OPENWORK_MODULE_ORIGIN, process.env.OPENWORK_MODULE_CREDENTIAL)
  try { console.log(JSON.stringify(await drainRecordings(client))) }
  finally { client.close() }
}
