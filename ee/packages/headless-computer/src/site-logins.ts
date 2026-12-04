import { z } from "zod"
import type { SiteLogin, SiteLoginSource } from "./types.js"

const CACHE_MS = 60_000
const DISABLED_MS = 5 * 60_000
const LIST_TIMEOUT_MS = 2_000
const RELEASE_TIMEOUT_MS = 5_000
const GUEST_TIMEOUT_MS = 5_000
const WAITING_NOTE = "A saved login for this site needs a person's approval. They can allow it with openwork secrets my-rule <name> --rule always, or an admin can allow it."

const descriptor = z.object({ secretRef: z.string(), label: z.string(), kind: z.string() }).loose()
const observationSchema = z.object({ url: z.string(), ok: z.boolean().optional(), availableSecrets: z.array(descriptor).optional() }).loose()
const keyReply = z.object({ ok: z.literal(true), publicKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/) })
const enrollReply = z.object({
  ok: z.literal(true),
  origin: z.string(),
  secrets: z.array(z.object({ secretRef: z.string().startsWith("sec_"), label: z.string(), kind: z.literal("password"), name: z.string(), username: z.string(), version: z.number().int() })),
})
const forgetReply = z.object({ ok: z.literal(true), removed: z.number().int().nonnegative(), secretRefs: z.array(z.string()).default([]) })
type Enrolled = z.infer<typeof enrollReply>["secrets"]
type GuestAction = { action: "key" } | { action: "enroll"; sealed: string } | { action: "forget"; origin: string }
type Guest = (action: GuestAction) => Promise<unknown>
type Result = Record<string, unknown>
type Conversation = {
  list?: { logins: SiteLogin[]; expiresAt: number }
  enrolled: Map<string, Enrolled>
  retry: Map<string, number>
  swept: Map<string, number>
  pending?: Promise<Result>
}

async function within<T>(ms: number, run: () => Promise<T>): Promise<T | undefined> {
  let clear = () => {}
  const deadline = new Promise<undefined>(resolve => {
    const timer = setTimeout(resolve, ms)
    clear = () => clearTimeout(timer)
  })
  try {
    return await Promise.race([deadline, run()])
  } catch {
    return undefined
  } finally {
    clear()
  }
}

function httpsOrigin(value: string) {
  const url = URL.parse(value)
  return url && url.protocol === "https:" && (value === url.origin || value.startsWith(`${url.origin}/`)) && !url.port ? url.origin : null
}

export class BrowserSiteLogins {
  private readonly conversations = new Map<string, Conversation>()

  delete(sessionId: string) {
    this.conversations.delete(sessionId)
  }

  afterPage(sessionId: string, result: Result, operation: "observe" | "act", source: SiteLoginSource, guest: Guest): Promise<Result> {
    if (result.ok !== true || result.isError === true) return Promise.resolve(result)
    const parsed = observationSchema.safeParse(operation === "observe" ? result : result.observation)
    if (!parsed.success || parsed.data.ok === false) return Promise.resolve(result)
    const state: Conversation = this.conversations.get(sessionId) ?? { enrolled: new Map(), retry: new Map(), swept: new Map() }
    this.conversations.set(sessionId, state)
    const pending = (state.pending ?? Promise.resolve()).then(async () => {
      const { url, availableSecrets } = parsed.data
      const origin = httpsOrigin(url)
      const { enrolled, retry } = state
      let refs = availableSecrets ?? []
      let refsChanged = false
      const remove = (gone: string[]) => {
        const removed = new Set(gone)
        const kept = refs.filter(secret => !removed.has(secret.secretRef))
        refsChanged ||= kept.length !== refs.length
        refs = kept
      }
      if (!state.list || state.list.expiresAt <= Date.now()) {
        const list = await within(LIST_TIMEOUT_MS, () => source.list())
        const disabled = list?.ok === false && (list.code === "feature_disabled" || list.code === "not_found")
        const logins = list?.ok ? list.logins : []
        state.list = { logins, expiresAt: Date.now() + (disabled ? DISABLED_MS : CACHE_MS) }
        for (const [site, at] of retry) if (at <= Date.now()) retry.delete(site)
        for (const [site, secrets] of enrolled) {
          if (secrets.every(secret => logins.some(login => login.origin === site && login.name === secret.name && login.usable))) continue
          const forgot = forgetReply.safeParse(await within(GUEST_TIMEOUT_MS, () => guest({ action: "forget", origin: site })))
          if (forgot.success) {
            enrolled.delete(site)
            retry.delete(site)
            state.swept.set(site, Date.now() + CACHE_MS)
            if (site === origin) remove(secrets.map(secret => secret.secretRef))
          }
        }
      }
      if (!origin) return result
      const entries = state.list.logins.filter(login => login.origin === origin)
      const usable = entries.filter(login => login.usable)
      let waiting = entries.filter(login => !login.usable).map(login => login.name)
      const previous = enrolled.get(origin) ?? []
      if (!usable.length && !previous.length && refs.length && (state.swept.get(origin) ?? 0) <= Date.now()) {
        state.swept.set(origin, Date.now() + CACHE_MS)
        const forgot = forgetReply.safeParse(await within(GUEST_TIMEOUT_MS, () => guest({ action: "forget", origin })))
        if (forgot.success) remove(forgot.data.secretRefs)
      }
      if ((retry.get(origin) ?? 0) <= Date.now() && usable.some(login => !previous.some(secret =>
        secret.name === login.name && secret.version === login.version && refs.some(ref => ref.secretRef === secret.secretRef && ref.label === secret.label && ref.kind === secret.kind),
      ))) {
        const enrollment = await this.enroll(sessionId, origin, source, guest)
        if (!enrollment) retry.set(origin, Date.now() + CACHE_MS)
        else {
          waiting = enrollment.waiting.map(login => login.name)
          if (!enrollment.secrets.length) retry.set(origin, Date.now() + CACHE_MS)
          else {
            remove(previous.map(secret => secret.secretRef))
            const merged = new Map(refs.map(secret => [secret.secretRef, secret]))
            for (const { secretRef, label, kind } of enrollment.secrets) merged.set(secretRef, { secretRef, label, kind })
            refs = [...merged.values()]
            refsChanged = true
            enrolled.set(origin, enrollment.secrets)
          }
        }
        if (!enrollment && !refsChanged) return result
      }
      const savedLogins = waiting.length ? { waiting: [...new Set(waiting)], note: WAITING_NOTE } : undefined
      if (!refsChanged && !savedLogins) return result
      const { availableSecrets: _listed, ...page } = parsed.data
      const observation = refsChanged ? { ...page, ...(refs.length ? { availableSecrets: refs } : {}) } : parsed.data
      return { ...(operation === "observe" ? observation : { ...result, observation }), ...(savedLogins ? { savedLogins } : {}) }
    }).catch(() => result)
    state.pending = pending
    void pending.then(() => { if (state.pending === pending) state.pending = undefined })
    return pending
  }

  private async enroll(sessionId: string, origin: string, source: SiteLoginSource, guest: Guest) {
    const key = keyReply.safeParse(await within(GUEST_TIMEOUT_MS, () => guest({ action: "key" })))
    if (!key.success) return null
    const claim = await within(RELEASE_TIMEOUT_MS, () => source.release({ sessionId, origin, publicKey: key.data.publicKey }))
    if (!claim?.ok) return null
    const { sealed } = claim
    if (sealed === null) return { secrets: [], waiting: claim.waiting }
    if (!/^[A-Za-z0-9_-]+$/.test(sealed)) return null
    const reply = enrollReply.safeParse(await within(GUEST_TIMEOUT_MS, () => guest({ action: "enroll", sealed })))
    if (!reply.success || reply.data.origin !== origin || reply.data.secrets.length !== claim.logins.length || !reply.data.secrets.every(secret =>
      claim.logins.some(login => login.name === secret.name && login.username === secret.username && login.label.trim() === secret.label && login.version === secret.version),
    )) return null
    return { secrets: reply.data.secrets, waiting: claim.waiting }
  }
}
