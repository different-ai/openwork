import { api } from "../api.ts"
import { dryRun, noArgs, openSession, type Context } from "../context.ts"
import { CliError } from "../io.ts"
import { field, items, optionalText, text } from "../json.ts"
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

/** `openwork notify me <message>`: the only target, for now, is the signed-in person. */
export async function me(context: Context): Promise<void> {
  const message = context.args.join(" ").trim()
  if (!message) throw new CliError("usage", "Say what to send: openwork notify me \"The nightly export finished\".")
  const body = {
    message,
    ...(context.flags.title ? { title: context.flags.title } : {}),
    ...(context.flags.link ? { link: context.flags.link } : {}),
    ...(context.flags.key ? { key: context.flags.key } : {}),
    level: context.flags.urgent ? "interrupt" : "inbox",
    via: viaFromFlags(context),
  }
  const session = await openSession(context)
  if (dryRun(context, "POST", NOTIFICATIONS, body)) return
  const answer = await api(context.io, session, "POST", NOTIFICATIONS, body)
  const result = text(answer, "result")
  const notification = field(answer, "notification")
  const deliveries = deliveriesOf(notification)
  const readable = result === "duplicate"
    ? "Not sent again: the same message (or --key) already went to you today."
    : [`Sent. It is in your OpenWork notifications.`, ...deliveries.map(describeDelivery)].join("\n")
  emit(context.io, context.json, { result, id: text(notification, "id"), deliveries }, readable)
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
