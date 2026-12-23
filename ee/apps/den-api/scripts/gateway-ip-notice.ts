import { createHash } from "node:crypto"
import { parseArgs } from "node:util"
import { and, eq, isNotNull, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, GatewayProviderTable, MemberTable, OrganizationTable } from "@openwork-ee/den-db/schema"
import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { db } from "../src/db.js"
import { env } from "../src/env.js"
import { organizationFeatureEnabled } from "../src/features.js"
import { readContacts, recipients } from "../src/gateway-ip-notifications.js"
import { reserveLifecycleEmail, settleLifecycleEmail } from "../src/lifecycle-emails/ledger.js"
import { sendEmail } from "../src/utils/email/send-email.js"

const digest = (text: string) => createHash("sha256").update(text).digest("hex")
const link = "https://openworklabs.com/docs/start-here/outbound-network-access#ai-gateway-outbound-ips"
const phases = {
  planned: "Planned change", week: "One-week reminder", day: "Final reminder",
  emergency: "Urgent change", complete: "Change complete",
}

export async function gatewayIpNotice(args: string[]) {
  const { values } = parseArgs({ args, options: {
    org: { type: "string", multiple: true }, date: { type: "string" }, phase: { type: "string" }, send: { type: "string" },
  } })
  const date = z.iso.date().parse(values.date)
  const phase = z.enum(["planned", "week", "day", "emergency", "complete"]).parse(values.phase)
  if (!values.org?.length || env.features.deployment !== "cloud") throw new Error("Choose affected Cloud organizations with --org")
  const addresses = new Set<string>()
  for (const id of new Set(values.org)) {
    if (!isDenTypeId("organization", id) || !await organizationFeatureEnabled(id, "gatewayIpNotifications")) throw new Error("Unknown organization or rollout disabled")
    const [org] = await db.$primary.select({ metadata: OrganizationTable.metadata }).from(OrganizationTable)
      .innerJoin(GatewayProviderTable, eq(GatewayProviderTable.organization_id, OrganizationTable.id))
      .where(and(eq(OrganizationTable.id, id), eq(GatewayProviderTable.status, "active"))).limit(1)
    if (!org || org.metadata?.deletionInProgress) throw new Error("Expected an active organization with a Gateway provider")
    const members = await db.$primary.select({ email: AuthUserTable.email, role: MemberTable.role }).from(MemberTable)
      .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
      .where(and(eq(MemberTable.organizationId, id), isNull(MemberTable.removedAt), isNotNull(MemberTable.joinedAt),
        eq(MemberTable.isSetupAgent, false), eq(AuthUserTable.emailVerified, true)))
    const targets = recipients(readContacts(id, org.metadata), members)
    if (!targets.length) throw new Error("No reachable contacts. Resolve before sending.")
    targets.forEach(address => addresses.add(address))
  }
  const title = `${phases[phase]}: OpenWork Cloud AI Gateway IPs (${date} UTC)`
  const action = phase === "complete" ? "Use the current list and remove addresses no longer listed as active."
    : "Add upcoming addresses and keep all active addresses, including those marked retiring."
  const message = `OpenWork Cloud AI Gateway outbound IP change date: ${date} UTC.\nIf you restrict access by source IP, review the linked list ${phase === "emergency" || phase === "complete" ? "now" : "before this date"}. ${action}\nIf you don’t restrict access by IP, no action is needed.`
  const approval = digest(JSON.stringify([title, message, link, [...addresses].sort()]))
  process.stdout.write([title, message, link, `${addresses.size} unique recipients`, `Preview ID: ${approval}`, ""].join("\n"))
  if (values.send === undefined) return { approval, count: addresses.size }
  if (values.send !== approval) throw new Error("Preview recipients and content again in the intended Cloud environment")
  if (env.devMode) throw new Error("Sending requires a live Cloud operator environment")
  const kind = `gateway_ip_${date}_${phase}`
  let sent = 0, failed = 0, skipped = 0
  for (const to of addresses) {
    const key = digest(to)
    if (!await reserveLifecycleEmail(kind, key, to)) { skipped++; continue }
    try {
      await sendEmail({ template: "notification", to, props: { title, message, link, gatewayNotice: true } })
    } catch {
      await settleLifecycleEmail(kind, key, { ok: false, error: "Check provider before retrying" })
      failed++
      continue
    }
    await settleLifecycleEmail(kind, key, { ok: true })
    sent++
  }
  process.stdout.write(`Accepted: ${sent}, failed: ${failed}, already recorded: ${skipped}\n`)
  if (failed) throw new Error("Review failed sends in the delivery ledger")
}

if (import.meta.main) {
  gatewayIpNotice(process.argv.slice(2)).then(() => process.exit(0), error => {
    console.error(error.message)
    process.exit(1)
  })
}
