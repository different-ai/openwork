import { isPreclaimAgentEmail } from "./preclaim-identity.js"

export function isSingleOrgOwnerEmailEligible(input: {
  email: string | null | undefined
  ownerEmails: readonly string[]
}) {
  const normalizedEmail = input.email?.trim().toLowerCase()
  if (!normalizedEmail || isPreclaimAgentEmail(normalizedEmail)) return false
  return input.ownerEmails.length === 0 || input.ownerEmails.includes(normalizedEmail)
}

export function resolveSingleOrgMembershipRole(input: {
  activeOwnerCount: number
  email: string | null | undefined
  ownerEmails: readonly string[]
}) {
  if (!input.email?.trim() || isPreclaimAgentEmail(input.email)) return null
  if (input.activeOwnerCount > 0) {
    return "member"
  }

  if (!isSingleOrgOwnerEmailEligible({
    email: input.email,
    ownerEmails: input.ownerEmails,
  })) {
    return null
  }

  return "owner"
}
