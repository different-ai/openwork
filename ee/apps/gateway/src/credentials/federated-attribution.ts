import type { GatewayProviderCredentialKind } from "@openwork/types/den/gateway"
import type { ProtocolFamily } from "@openwork-ee/gateway-upstreams"

export function applyFederatedAttribution(kind: GatewayProviderCredentialKind, memberId: string, family: ProtocolFamily,
  url: URL, headers: Headers, body: Record<string, unknown> | null | undefined, email?: string): boolean {
  const labels = { openwork_member: memberId }
  if (kind === "aws_assume_role" && family === "bedrock") {
    const metadata = email ? { ...labels, openwork_email: email } : labels
    if (/\/invoke(?:-with-response-stream)?$/.test(url.pathname)) {
      headers.set("X-Amzn-Bedrock-Request-Metadata", JSON.stringify(metadata))
      return false
    }
    if (!body || !/\/converse(?:-stream)?$/.test(url.pathname)) return false
    const existing = body.requestMetadata
    const entries = existing && typeof existing === "object" && !Array.isArray(existing) ? Object.entries(existing) : []
    const custom = entries.filter(([key]) => key !== "openwork_member" && key !== "openwork_email")
    body.requestMetadata = { ...Object.fromEntries(custom.slice(0, 16 - Object.keys(metadata).length)), ...metadata }
    return true
  }
  if (kind !== "gcp_workload_identity" || !body) return false
  if (family === "google_vertex_anthropic") {
    headers.set("X-Vertex-AI-Labels", Buffer.from(JSON.stringify(labels)).toString("base64"))
    return false
  }
  if (family !== "google_vertex" || !/:(?:streamGenerateContent|generateContent)$/.test(url.pathname)) return false
  const existing = body.labels
  body.labels = { ...(existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {}), ...labels }
  return true
}
