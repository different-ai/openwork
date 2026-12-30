import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { join } from "node:path"

export const sha = data => createHash("sha256").update(data).digest("hex")

export function readRelease(folder, approval) {
  if (!approval || !/^[0-9a-f]{64}$/.test(approval)) throw new Error("Pin the operator-approved release digest.")
  const manifest = readFileSync(join(folder, "review.json"), "utf8")
  if (sha(manifest) !== approval) throw new Error("The release differs from the approved review.")
  const review = JSON.parse(manifest)
  const client = readFileSync(join(folder, "client.mjs"), "utf8")
  const server = readFileSync(join(folder, "server.mjs"), "utf8")
  if (review.format !== 1 || review.client !== sha(client) || review.server !== sha(server)) {
    throw new Error("Release contents changed after review.")
  }
  return { review, client, server, digest: approval }
}
