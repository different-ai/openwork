import { connect } from "../../../packages/module-host/client.mjs"

const client = connect(process.env.OPENWORK_MODULE_ORIGIN, process.env.OPENWORK_MODULE_CREDENTIAL)
try {
  const key = process.argv[2]
  const { value, revision } = await client.call("projects.open@1", { key })
  const checks = [
    { name: "unique-card-ids", passed: new Set(value.cards.map(card => card.id)).size === value.cards.length },
    { name: "has-deliverables", passed: value.cards.length > 0 && value.cards.every(card => card.title.trim().length > 0) },
  ]
  const { value: evidence } = await client.call("projects.tested@1", { key, digest: value.digest, revision, checks })
  console.log(JSON.stringify(evidence))
} finally { client.close() }
