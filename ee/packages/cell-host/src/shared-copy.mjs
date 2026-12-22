import { pathToFileURL } from "node:url"
import { celldNamespaceKey, namespaceHash } from "./identity.mjs"
import { createBucketClient } from "./s3.mjs"

const classes = new Map([
  ["cloud-chats", "ChatCell"],
  ["artifact-storage", "ArtifactDatabase"],
])

// For workerd 1.20261205.1, all SQLite snapshots, WAL segments and leader epochs
// are relative to the namespace. Alarm indexes live separately and require draining.
export async function copyNamespace(name, source, target, apply = false) {
  if (!classes.has(name)) throw new Error("unknown source fleet")
  const hash = namespaceHash(celldNamespaceKey("openwork-" + name, classes.get(name)))
  const prefix = "v1/do/" + hash + "/"
  async function inspect() {
    const [nodes, alarms, keys] = await Promise.all([source.nodes(), source.keys("v1/alarms/"), source.keys("v1/do/")])
    const live = nodes.filter(n => n.fresh).length
    if (apply && live) throw new Error("stop the source fleet and wait for leases to expire")
    if (apply && alarms.length) throw new Error("drain source alarms before moving the namespace")
    if (!keys.length || keys.some(k => !k.startsWith(prefix) || !/^[a-f0-9]{64}\/[a-z0-9_/-]+(?:\.json)?$/.test(k.slice(prefix.length)))) {
      throw new Error("empty or unexpected source namespace")
    }
    const cells = new Set(keys.map(key => key.split("/")[3]))
    const all = new Set(keys)
    for (const id of cells) if (!all.has(prefix + id + "/leader.json")) throw new Error("missing cell leader")
    return { keys: keys.sort(), cells: cells.size, live, alarms: alarms.length }
  }
  const before = await inspect()
  const existing = new Set(await target.keys(prefix))
  const expected = new Set(before.keys)
  if ([...existing].some(key => !expected.has(key))) throw new Error("unexpected destination data")
  let copied = 0, verified = 0
  if (apply) {
    const queue = [...before.keys]
    await Promise.all(Array.from({ length: 6 }, async () => {
      while (queue.length) {
        const key = queue.pop()
        const data = await source.bytes(key)
        if (!existing.has(key)) {
          await target.create(key, data)
          copied++
        }
        if (!data.equals(await target.bytes(key))) throw new Error("destination differs from frozen source")
        verified++
      }
    }))
    const after = await inspect()
    const same = keys => keys.length === expected.size && keys.every(k => expected.has(k))
    if (!same(after.keys) || !same(await target.keys(prefix))) throw new Error("inventory changed during copy")
  }
  return { cells: before.cells, objects: before.keys.length, live: before.live, alarms: before.alarms, existing: existing.size, copied, verified }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [name, flag, ...rest] = process.argv.slice(2)
  const bucket = process.env.WORKERD_RUNNER_BUCKET
  if (!classes.has(name) || (flag && flag !== "--apply") || rest.length || !bucket?.endsWith("/headless-runner")) {
    throw new Error("set WORKERD_RUNNER_BUCKET and pass artifact-storage|cloud-chats [--apply]")
  }
  const source = createBucketClient({ bucket: bucket.replace(/headless-runner$/, name) })
  console.log(await copyNamespace(name, source, createBucketClient({ bucket }), flag === "--apply"))
}
