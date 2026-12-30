import { files } from "../assets.mjs"
import { sampleRevisions } from "./preview.mjs"

export function fleetAssets() {
  const assets = files({
    "/fleet": "web/fleet.html", "/fleet.mjs": "web/fleet.mjs", "/fleet.css": "web/fleet.css",
    "/client.mjs": "../../../packages/module-host/client.mjs", "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
  const choices = sampleRevisions().map(({ source, ...entry }) => ({ ...entry, title: JSON.parse(source).name }))
  assets.set("/revisions.json", { type: "application/json", body: Buffer.from(JSON.stringify(choices)) })
  return assets
}
