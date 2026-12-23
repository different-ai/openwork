import { decryptDatabaseBytes, encryptDatabaseBytes } from "@openwork-ee/den-db"
import { z } from "zod"
import { organizationRoleValueIncludes } from "./organization-role-hierarchy.js"

const email = z.string().trim().max(254).email().toLowerCase()
export const contactsSchema = z.object({
  notifyAdmins: z.boolean(),
  contacts: z.array(email).max(10),
}).strict().refine(v => v.notifyAdmins || v.contacts.length > 0, "Keep at least one notification destination.")
  .refine(v => new Set(v.contacts).size === v.contacts.length, "Remove duplicate addresses.")
export type Contacts = z.infer<typeof contactsSchema>

export function encodeContacts(orgId: string, value: Contacts) {
  const payload = JSON.stringify({ purpose: "gateway-ip-notices", orgId, value: contactsSchema.parse(value) })
  return Buffer.from(encryptDatabaseBytes(Buffer.from(payload))).toString("base64")
}

export function readContacts(orgId: string, metadata: Record<string, unknown> | null): Contacts {
  const encoded = metadata?.gatewayIpContacts
  if (encoded === undefined) return { notifyAdmins: true, contacts: [] }
  if (typeof encoded !== "string") throw new Error("Invalid notification contacts")
  const payload = JSON.parse(Buffer.from(decryptDatabaseBytes(Buffer.from(encoded, "base64"))).toString())
  if (payload.purpose !== "gateway-ip-notices" || payload.orgId !== orgId) throw new Error("Incorrect notification scope")
  return contactsSchema.parse(payload.value)
}

export function recipients(settings: Contacts, members: { role: string; email: string }[]) {
  const admins = settings.notifyAdmins ? members.filter(m => ["owner", "admin"].some(role => organizationRoleValueIncludes(m.role, role))).map(m => m.email) : []
  return [...new Set([...admins, ...settings.contacts].map(address => email.parse(address)))].sort()
}
