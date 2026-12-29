import { files } from "./assets.mjs"

export function sessionAssets() {
  return files({
    "/inbox": "web/inbox.html", "/decisions": "web/inbox.html", "/inbox.mjs": "web/inbox.mjs",
    "/inbox.css": "web/inbox.css", "/client.mjs": "../../../packages/module-host/client.mjs",
    "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
