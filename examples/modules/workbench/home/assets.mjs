import { files } from "../assets.mjs"
export function homeAssets() {
  return files({
    "/home": "web/home.html", "/home.mjs": "web/home.mjs", "/home.css": "web/home.css",
    "/client.mjs": "../../../packages/module-host/client.mjs", "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
