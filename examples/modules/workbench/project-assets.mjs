import { files } from "./assets.mjs"
export function projectAssets() {
  return files({
    "/board": "web/project.html", "/counter": "web/project.html", "/project.mjs": "web/project.mjs",
    "/project.css": "web/project.css", "/project-client.mjs": "project-client.mjs",
    "/client.mjs": "../../../packages/module-host/client.mjs", "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}