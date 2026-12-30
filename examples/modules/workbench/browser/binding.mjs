import { writeFile } from "node:fs/promises"
import { loadExtension } from "../../../../packages/cli/src/extension-source.ts"

const [providerFile, viewerFile, output] = process.argv.slice(2)
const { BROWSER_ORG: organizationId, BROWSER_TOKEN: token, BROWSER_ORIGIN: origin = "http://127.0.0.1:4327" } = process.env
if (!organizationId || !token || !providerFile || !viewerFile || !output) {
  throw new Error("Set BROWSER_ORG and BROWSER_TOKEN. Pass provider.json, viewer.json and a new private output file.")
}
const target = new URL(origin)
if (origin !== target.origin || !(target.protocol === "https:" || (target.protocol === "http:" && target.hostname === "127.0.0.1"))) {
  throw new Error("Supply an exact HTTPS origin or a literal IPv4 loopback HTTP origin.")
}
const provider = await loadExtension(providerFile, "review")
const viewer = await loadExtension(viewerFile, "review")
const permissions = ["service.browser-lab.describeTab", "channel.browser-lab.viewport.watch", "channel.browser-lab.viewport.control"]
if (provider.release.id !== "browser-lab" || viewer.release.id !== "review-browser" ||
    provider.release.backend?.binding !== "chromium" || !provider.backend || !viewer.release.client ||
    viewer.release.servicePermissions?.length !== permissions.length || !permissions.every(key => viewer.release.servicePermissions.includes(key))) {
  throw new Error("Check the two browser releases before creating a binding.")
}
await writeFile(output, JSON.stringify([{
  organizationId, extensionId: "browser-lab", binding: "chromium", origin, token,
  descriptorDigest: provider.backend.digest, functions: ["describeTab"], reads: ["describeTab"],
  permissions: [], requiredPermissions: [],
  publication: {
    digest: provider.digest, machines: ["tab"],
    consumers: [{ id: "review-browser", digest: viewer.digest, permissions }],
  },
}], null, 2) + "\n", { mode: 0o600, flag: "wx" })
console.log("Compare these digests with the releases you reviewed before mounting the private binding.")
console.log("Provider", provider.digest)
console.log("Viewer", viewer.digest)
