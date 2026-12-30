import { files } from "../assets.mjs"
export function accountAssets() {
  return files({
    "/invoice": "web/invoice.html", "/invoice.mjs": "web/invoice.mjs", "/invoice.css": "web/invoice.css",
    "/client.mjs": "../../../packages/module-host/client.mjs", "/base.css": "web/base.css", "/access.mjs": "web/access.mjs",
  })
}
