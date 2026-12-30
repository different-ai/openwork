import { files } from "./assets.mjs"

export function launcherAssets() {
  return files({
    "/": "web/launcher.html", "/apps": "web/launcher.html",
    "/launcher.mjs": "web/launcher.mjs", "/launcher.css": "web/launcher.css",
    "/client.mjs": "../../../packages/module-host/client.mjs",
    "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
