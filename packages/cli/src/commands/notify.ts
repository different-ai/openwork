import { api, ApiError } from "../api.ts"
import { confirmDestructive, dryRun, noArgs, openSession, splitList, withRecentSignIn, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { count, field, items, optionalText, strings, text } from "../json.ts"
import { emit, table } from "../output.ts"

const NOTIFICATIONS = "/v1/notifications"
const DESTINATIONS = new Set(["desktop", "slack", "email"])

type Delivery = { destination: string; status: string; reason: string | null }

function deliveriesOf(value: unknown): Delivery[] {
  return items(value, "deliveries").map((entry) => ({
    destination: text(entry, "destination"),
    status: text(entry, "status"),
    reason: optionalText(entry, "reason"),
  }))
}

function viaFromFlags(context: Context): string[] | "auto" {
  const wanted = context.flags.via?.trim()
  if (!wanted || wanted === "auto") return "auto"
  const via = [...new Set(wanted.split(",").map((entry) => entry.trim()).filter(Boolean))]
  const unknown = via.find((entry) => !DESTINATIONS.has(entry))
  if (unknown || via.length === 0) throw new CliError("usage", `"${unknown ?? wanted}" is not a destination. Use desktop, slack, email (comma-separated) or auto.`)
  return via
}

function describeDelivery(delivery: Delivery): string {
  if (delivery.status === "sent") return `${delivery.destination}: sent`
  if (delivery.status === "queued") return delivery.reason ? `${delivery.destination}: waiting (${delivery.reason})` : `${delivery.destination}: shows on your desktop`
  return `${delivery.destination}: not sent (${delivery.reason ?? "unknown"})`
}

const MEMBER_NOTIFICATIONS = `${NOTIFICATIONS}/members`
const MAX_DISPLAYED_RECIPIENTS = 20
const NOTIFY_MEMBERS_PERMISSION = "notifications.send_to_members"

type Recipients = "everyone" | string[]

function describeMemberDelivery(delivery: Delivery): string {
  return delivery.status === "queued" && !delivery.reason ? `${delivery.destination}: queued for their desktop` : describeDelivery(delivery)
}

function describeMembers(answer: unknown): string {
  const duplicate = count(answer, "duplicate")
  const rateLimited = count(answer, "rateLimited")
  const failed = count(answer, "failed")
  const results = items(answer, "results")
  return [
    `Sent to ${count(answer, "delivered")} of ${count(answer, "recipients")} people.`,
    ...(duplicate ? [`${duplicate} already had this message today.`] : []),
    ...(rateLimited ? [`${rateLimited} not sent: they have had too many notifications.`] : []),
    ...(failed ? [`${failed} not sent: something went wrong. Send it to them again.`] : []),
    ...results.slice(0, MAX_DISPLAYED_RECIPIENTS).map((entry) => {
      const name = (optionalText(entry, "name") ?? optionalText(entry, "email") ?? text(entry, "memberId")).replace(/\p{Cc}/gu, "")
      const result = text(entry, "result")
      if (result === "rate_limited") return `${name}: not sent (too many notifications)`
      if (result === "failed") return `${name}: not sent (something went wrong)`
      if (result === "duplicate") return `${name}: already had this message today`
      return `${name}: ${deliveriesOf(entry).map(describeMemberDelivery).join("; ") || "inbox only"}`
    }),
    ...(results.length > MAX_DISPLAYED_RECIPIENTS ? [`…and ${results.length - MAX_DISPLAYED_RECIPIENTS} more.`] : []),
  ].join("\n")
}

async function send(context: Context, args: string[], example: string, to?: Recipients): Promise<void> {
  const message = args.join(" ").trim()
  if (!message) throw new CliError("usage", `Say what to send: openwork notify ${example} "The nightly export finished".`)
  const body = {
    message,
    ...(context.flags.title ? { title: context.flags.title } : {}),
    ...(context.flags.link ? { link: context.flags.link } : {}),
    ...(context.flags.key ? { key: context.flags.key } : {}),
    level: context.flags.urgent ? "interrupt" : "inbox",
    via: viaFromFlags(context),
    ...(to === undefined ? {} : { to }),
  }
  if (to === undefined) {
    const session = await openSession(context)
    if (dryRun(context, "POST", NOTIFICATIONS, body)) return
    return emitOwn(context, await api(context.io, session, "POST", NOTIFICATIONS, body))
  }
  if (dryRun(context, "POST", MEMBER_NOTIFICATIONS, body)) return
  if (to === "everyone") await confirmDestructive(context, "Send this notification to everyone in the organization?")
  const session = await openSession(context)
  const answer = await withRecentSignIn(context, session, (current) => api(context.io, current, "POST", MEMBER_NOTIFICATIONS, body)).catch((error: unknown) => {
    if (error instanceof ApiError) {
      if (error.status === 403 && optionalText(error.details, "requiredPermission") === NOTIFY_MEMBERS_PERMISSION) {
        throw new CliError(error.code, 'You need the "Notify members" permission. Owners and super admins have it by default; ask your organization owner.', error.details)
      }
      if (error.status === 404 && error.code === "member_not_found") {
        const unknown = strings(error.details, "unknown")
        if (unknown.length) throw new CliError(error.code, `No notification sent. Members not found: ${unknown.join(", ")}.`, error.details)
      }
    }
    throw error
  })
  emit(context.io, context.json, answer, describeMembers(answer))
}

function emitOwn(context: Context, answer: unknown): void {
  const result = text(answer, "result")
  const notification = field(answer, "notification")
  const deliveries = deliveriesOf(notification)
  const readable = result === "duplicate"
    ? "Not sent again: the same message (or --key) already went to you today."
    : [`Sent. It is in your OpenWork notifications.`, ...deliveries.map(describeDelivery)].join("\n")
  emit(context.io, context.json, { result, id: text(notification, "id"), deliveries }, readable)
}

export async function me(context: Context): Promise<void> {
  return send(context, context.args, "me")
}

export async function everyone(context: Context): Promise<void> {
  return send(context, context.args, "everyone", "everyone")
}

export async function member(context: Context): Promise<void> {
  const [recipient, ...message] = context.args
  const to = splitList(recipient)
  if (!to.length) throw new CliError("usage", "Say who to notify: use a member email address or ID, or separate several with commas.")
  return send(context, message, "member <email-or-id>", to)
}

export async function list(context: Context): Promise<void> {
  noArgs(context)
  const session = await openSession(context)
  const answer = await api(context.io, session, "GET", NOTIFICATIONS)
  const rows = items(answer, "notifications").map((entry) => ({
    id: text(entry, "id"),
    title: text(entry, "title"),
    level: text(entry, "level"),
    createdAt: text(entry, "createdAt"),
    deliveries: deliveriesOf(entry),
  }))
  emit(context.io, context.json, { notifications: rows }, rows.length
    ? table(["SENT", "LEVEL", "TITLE", "DELIVERED"], rows.map((row) => [row.createdAt, row.level, row.title, row.deliveries.map(describeDelivery).join("; ") || "inbox only"]))
    : "You have no notifications.")
}
