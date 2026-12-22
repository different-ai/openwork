const PRECLAIM_AGENT_EMAIL_DOMAIN = "agents.openwork.invalid"

export function preclaimAgentEmail(bootstrapId: string): string {
  return `agent+${bootstrapId}@${PRECLAIM_AGENT_EMAIL_DOMAIN}`
}

export function isPreclaimAgentEmail(email: string | null | undefined): boolean {
  return typeof email === "string" && email.trim().toLowerCase().endsWith(`@${PRECLAIM_AGENT_EMAIL_DOMAIN}`)
}
