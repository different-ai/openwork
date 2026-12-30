import { files } from "../assets.mjs"

export function renderAssets() {
  return files({
    "/lighting": "web/render.html", "/studio": "web/render.html", "/render.mjs": "web/render.mjs",
    "/render.css": "web/render.css", "/client.mjs": "../../../packages/module-host/client.mjs",
    "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
