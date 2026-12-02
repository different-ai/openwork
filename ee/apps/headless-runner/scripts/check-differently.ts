import { verifyDifferentlyTemplate } from "@openwork-ee/headless-computer"
import { loadConfig } from "../src/config.js"
import { differentlyWorkspaces } from "../src/differently-workspace.js"
import { differentlyPolicy } from "../src/workbot-computers.js"

async function check() {
  const config = loadConfig().differently
  if (!config) throw new Error("Configure the HEADLESS_DIFFERENTLY variables on the runner first.")
  const policy = differentlyPolicy(config)
  await policy.verifyProject()
  const workspaces = differentlyWorkspaces(config)
  const portable = await workspaces.verifyPortable()
  await verifyDifferentlyTemplate({
    ...config, requiredCapabilities: portable ? [...policy.requiredCapabilities, "workspace.restore"] : policy.requiredCapabilities,
  })
  process.stdout.write(JSON.stringify({
    backend: "differently", template: config.template, projectVerified: true, templateVerified: true,
    workspaceOpen: portable, seed: portable ? config.seed : undefined,
    integrationFlag: await policy.enabled(), workspaceFlag: await policy.portable(),
  }, null, 2) + "\n")
}

check().catch(() => {
  console.error("Differently verification failed. Check the runner environment, project key scopes, published template and seed, eligible pools, and Den callback configuration.")
  process.exitCode = 1
})
