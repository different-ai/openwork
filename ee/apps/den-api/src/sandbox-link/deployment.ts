import { sandboxLinkPortModeSchema, type SandboxRunnerLink } from "@openwork/types/den/sandbox-link"
import { parseSandboxLinkAddress } from "./address.js"

const requiredKeys = [
  "DEN_SANDBOX_LINK_URL",
  "DEN_SANDBOX_LINK_PROJECT_ID",
  "DEN_SANDBOX_LINK_TEMPLATE",
  "DEN_SANDBOX_LINK_API_KEY",
] as const

type DeploymentEnv = Partial<Record<typeof requiredKeys[number] | "DEN_SANDBOX_LINK_PORT_MODE" | "DEN_SANDBOX_LINK_CONTRACT_COMMIT", string>>

export function parseDeploymentSandboxLink(input: DeploymentEnv, devMode: boolean): SandboxRunnerLink | undefined {
  const [urlKey, projectKey, templateKey, apiKeyName] = requiredKeys
  const rawUrl = input[urlKey]?.trim()
  const projectId = input[projectKey]?.trim()
  const template = input[templateKey]?.trim()
  const apiKey = input[apiKeyName]?.trim()
  const portMode = input.DEN_SANDBOX_LINK_PORT_MODE?.trim() || "native"
  const contractCommit = input.DEN_SANDBOX_LINK_CONTRACT_COMMIT?.trim().toLowerCase() || undefined
  if (!requiredKeys.some((key) => input[key]?.trim()) && !input.DEN_SANDBOX_LINK_PORT_MODE?.trim() && !contractCommit) return undefined
  if (!rawUrl || !projectId || !template || !apiKey) {
    const missing = requiredKeys.filter((key) => !input[key]?.trim())
    throw new Error(`The deployment sandbox link is missing: ${missing.join(", ")}.`)
  }
  const url = parseSandboxLinkAddress(rawUrl, devMode)
  if (!url) throw new Error(`${urlKey} must be an HTTPS address without credentials, a query, or a fragment. In development, HTTP is allowed on loopback only.`)
  if (projectId.length > 128) throw new Error(`${projectKey} must be at most 128 characters.`)
  if (template.length > 128) throw new Error(`${templateKey} must be at most 128 characters.`)
  const mode = sandboxLinkPortModeSchema.safeParse(portMode)
  if (!mode.success) throw new Error("DEN_SANDBOX_LINK_PORT_MODE must be native or gateway.")
  if (contractCommit !== undefined && !/^[0-9a-f]{40}$/.test(contractCommit)) {
    throw new Error("DEN_SANDBOX_LINK_CONTRACT_COMMIT must be a 40-digit hexadecimal commit.")
  }
  return { url, projectId, template, apiKey, portMode: mode.data, ...(contractCommit === undefined ? {} : { contractCommit }) }
}
