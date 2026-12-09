import type { Hono, MiddlewareHandler } from "hono"
import { bodyLimit } from "hono/body-limit"
import { html } from "hono/html"
import { describeRoute, validator } from "hono-openapi"
import { z } from "zod"
import { env } from "../../env.js"
import { isLifecycleUnsubscribed, recordLifecycleUnsubscribe, removeLifecycleUnsubscribe } from "../../lifecycle-emails/ledger.js"
import { LIFECYCLE_EMAIL_TOPICS, verifyUnsubscribeToken, type LifecycleEmailTopic } from "../../lifecycle-emails/policy.js"
import { publicRoute, queryValidator } from "../../middleware/index.js"
import type { AuthContextVariables } from "../../session.js"

const UNSUBSCRIBE_PATH = "/v1/email/unsubscribe"
const PREFERENCES_PATH = "/v1/email/preferences"
const TRANSACTIONAL_NOTICE = "Invitations and sign-in emails still arrive."
const topicCopy = {
  onboarding: { name: "Getting-started tips", description: "How to set up OpenWork and get more out of your first tasks." },
  usage_alerts: { name: "Usage and limit alerts", description: "Warnings when usage jumps or you're nearing a limit." },
  product_updates: { name: "Product updates", description: "News about new features and changes to OpenWork." },
} satisfies Record<LifecycleEmailTopic, { name: string; description: string }>

const signedAddressSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(255),
  token: z.string().trim().min(16).max(128)
    .refine((token) => Buffer.from(token, "base64url").toString("base64url") === token),
})
const unsubscribeQuerySchema = signedAddressSchema.extend({
  topic: z.enum(LIFECYCLE_EMAIL_TOPICS).optional(),
})
const preferencesFormSchema = signedAddressSchema.extend({
  topic: z.enum([...LIFECYCLE_EMAIL_TOPICS, "all"]),
  state: z.enum(["on", "off"]),
})
type SignedAddress = z.infer<typeof signedAddressSchema>

const privateEmailPage: MiddlewareHandler = async (c, next) => {
  c.header("Cache-Control", "no-store")
  c.header("Referrer-Policy", "no-referrer")
  c.header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'")
  await next()
}

const smallEmailForm = bodyLimit({ maxSize: 4096 })

function page(title: string, body: ReturnType<typeof html>) {
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>
  body{font-family:-apple-system,'Segoe UI',Helvetica,Arial,sans-serif;background:#F0F1F3;color:#1C2024;margin:0;padding:64px 16px}
  main{max-width:480px;margin:0 auto;background:#fff;border:1px solid #E1E4E8;border-radius:16px;padding:32px;overflow-wrap:anywhere}
  h1{font-size:20px;margin:0 0 8px} h2{font-size:16px;margin:0 0 4px}
  p{color:#60646C;font-size:15px;line-height:24px;margin:0} p+p, nav{margin-top:12px}
  section{margin-top:16px;border-top:1px solid #E1E4E8;padding-top:16px}
  button{margin-top:8px;font:inherit;font-size:14px;padding:6px 12px;border:1px solid #D0D4D9;border-radius:8px;background:#F0F1F3;color:inherit;cursor:pointer}
  button:disabled{color:#60646C;cursor:default}
</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`
}

function invalidLinkPage() {
  return page("This link doesn't work", html`<p>The unsubscribe link is incomplete or was changed. Use the link from the most recent email.</p>`)
}

function validToken({ email, token }: SignedAddress) {
  return verifyUnsubscribeToken(email, token, env.betterAuthSecret)
}

function preferenceControl({ email, token }: SignedAddress, topic: LifecycleEmailTopic | "all", optedOut: boolean, disabled = false) {
  const state = optedOut ? "on" : "off"
  const label = topic === "all" ? (optedOut ? "Resubscribe" : "Unsubscribe from everything") : (optedOut ? "Turn on" : "Turn off")
  const accessibleLabel = topic === "all" ? label : `${label}: ${topicCopy[topic].name}`
  return html`<form method="post" action="${PREFERENCES_PATH}">
    <input type="hidden" name="email" value="${email}">
    <input type="hidden" name="token" value="${token}">
    <input type="hidden" name="topic" value="${topic}">
    <input type="hidden" name="state" value="${state}">
    <button type="submit" aria-label="${accessibleLabel}" ${disabled ? "disabled" : ""}>${label}</button>
  </form>`
}

async function preferencesPage(address: SignedAddress, confirmation?: string) {
  const allOff = await isLifecycleUnsubscribed(address.email)
  const topics = await Promise.all(LIFECYCLE_EMAIL_TOPICS.map(async (topic) => {
    const off = allOff || await isLifecycleUnsubscribed(address.email, topic)
    const { name, description } = topicCopy[topic]
    return html`<section>
      <h2>${name}</h2><p>${description}</p>
      <p>Status: <strong>${off ? "Off" : "On"}</strong></p>
      ${preferenceControl(address, topic, off, allOff)}
    </section>`
  }))

  return page("Email preferences", html`
    <p>Choose which OpenWork emails to receive at <strong>${address.email}</strong>.</p>
    <p>${TRANSACTIONAL_NOTICE}</p>
    ${confirmation ? html`<p role="status"><strong>${confirmation}</strong></p>` : ""}
    <section>
      <h2>All OpenWork reminder and update emails</h2>
      ${allOff ? html`<p>All topics are off. Resubscribe to restore your previous topic settings.</p>` : ""}
      ${preferenceControl(address, "all", allOff)}
    </section>
    ${topics}`)
}

export function registerEmailRoutes<T extends { Variables: AuthContextVariables }>(app: Hono<T>) {
  const unsubscribeRoute = describeRoute({
    hide: true,
    tags: ["Email"],
    summary: "Unsubscribe from lifecycle reminder emails",
    description: "Records an opt-out for the signed address and optional topic. Invitations and sign-in emails are not affected.",
    responses: { 200: { description: "Unsubscribed." }, 400: { description: "Invalid or tampered link." } },
  })
  const preferencesRoute = describeRoute({
    hide: true,
    tags: ["Email"],
    summary: "Manage lifecycle email preferences",
    description: "Reads or updates preferences for the signed address. Invitations and sign-in emails are not affected.",
    responses: { 200: { description: "Email preferences page." }, 400: { description: "Invalid or tampered link or form." } },
  })

  const htmlUnsubscribeQuery = validator("query", unsubscribeQuerySchema, (result, c) => {
    if (!result.success) return c.html(invalidLinkPage(), 400)
  })
  const htmlPreferencesQuery = validator("query", signedAddressSchema, (result, c) => {
    if (!result.success) return c.html(invalidLinkPage(), 400)
  })
  const htmlPreferencesForm = validator("form", preferencesFormSchema, (result, c) => {
    if (!result.success) return c.html(invalidLinkPage(), 400)
  })

  app.get(UNSUBSCRIBE_PATH, unsubscribeRoute, publicRoute, privateEmailPage, htmlUnsubscribeQuery, async (c) => {
    const { email, token, topic } = c.req.valid("query")
    if (!validToken({ email, token })) return c.html(invalidLinkPage(), 400)
    if (c.req.raw.method === "HEAD") return c.body(null, 200)
    await recordLifecycleUnsubscribe(email, topic)

    const signedQuery = new URLSearchParams({ email, token })
    const copy = topic ? topicCopy[topic] : undefined
    return c.html(page("You're unsubscribed", html`
      ${copy
        ? html`<p>You won't get these emails anymore: <strong>${copy.name}</strong>. ${copy.description}</p><p>Your other email preferences haven't changed.</p>`
        : html`<p>You won't get OpenWork reminder or update emails anymore.</p>`}
      <p>${TRANSACTIONAL_NOTICE}</p>
      <nav>
        <p><a href="${PREFERENCES_PATH}?${signedQuery.toString()}">Manage email preferences</a></p>
      </nav>`))
  })

  app.post(UNSUBSCRIBE_PATH, unsubscribeRoute, publicRoute, privateEmailPage, queryValidator(unsubscribeQuerySchema), smallEmailForm, async (c) => {
    const { email, token, topic } = c.req.valid("query")
    if (!validToken({ email, token })) return c.json({ error: "invalid_unsubscribe_token" }, 400)
    const form = await c.req.formData().catch(() => null)
    const values = form?.getAll("List-Unsubscribe")
    if (values?.length !== 1 || values[0] !== "One-Click") return c.json({ error: "invalid_one_click_form" }, 400)
    await recordLifecycleUnsubscribe(email, topic)
    return c.json({ ok: true })
  })

  app.get(PREFERENCES_PATH, preferencesRoute, publicRoute, privateEmailPage, htmlPreferencesQuery, async (c) => {
    const address = c.req.valid("query")
    if (!validToken(address)) return c.html(invalidLinkPage(), 400)
    return c.html(await preferencesPage(address))
  })

  app.post(PREFERENCES_PATH, preferencesRoute, publicRoute, privateEmailPage, smallEmailForm, htmlPreferencesForm, async (c) => {
    const { email, token, topic, state } = c.req.valid("form")
    if (!validToken({ email, token })) return c.html(invalidLinkPage(), 400)

    const scope = topic === "all" ? undefined : topic
    if (state === "on") await removeLifecycleUnsubscribe(email, scope)
    else await recordLifecycleUnsubscribe(email, scope)
    return c.html(await preferencesPage({ email, token }, "Your email preferences were saved."))
  })
}
