import type { GatewayProviderCredentialKind } from "@openwork/types/den/gateway"
import type { ProtocolFamily } from "@openwork-ee/gateway-upstreams"

/** Apply the authenticated member after model routing and before signing the request. */
export function applyFederatedAttribution(kind: GatewayProviderCredentialKind, memberId: string, family: ProtocolFamily,
  url: URL, headers: Headers, body: Record<string, unknown>): boolean {
  const labels = { openwork_member: memberId }
  if (kind === "gcp_workload_identity" && family === "google_vertex_anthropic") {
    headers.set("X-Vertex-AI-Labels", Buffer.from(JSON.stringify(labels)).toString("base64"))
    return false
  }
  let field: "requestMetadata" | "labels"
  if (kind === "aws_assume_role" && family === "bedrock" && /\/converse(?:-stream)?$/.test(url.pathname)) field = "requestMetadata"
  else if (kind === "gcp_workload_identity" && family === "google_vertex" && /:(?:streamGenerateContent|generateContent)$/.test(url.pathname)) field = "labels"
  else return false
  const existing = body[field]
  body[field] = { ...(existing && typeof existing === "object" && !Array.isArray(existing) ? existing : {}), ...labels }
  return true
}
