import { randomUUID } from "node:crypto"
import { check, operation, z } from "../../../packages/module-host/index.mjs"

const item = { key: z.uuid() }
const version = { ...item, revision: z.int().positive() }
const fields = { title: z.string().trim().min(1).max(96), body: z.string().trim().min(1).max(6000) }
const address = z.email().max(254)
const missing = "This note is unavailable. Check the account, item ID or sharing period."
const read = (ctx, key) => ctx.get("notes", key)
const owned = (ctx, { key }) => ctx.identity.kind === "person" && read(ctx, key)?.value.owner === ctx.identity.actor
const summary = ({ key, revision, value }) => ({
  key, revision, title: value.title, updated: value.updated, source: value.source, share: value.share,
})
const receipt = ({ key, revision }) => ({ key, revision })
const define = (action, title, schema, handler, opts = {}) =>
  operation(action, title, z.strictObject(schema), handler, { visibility: "external", ...opts })

export const shelf = {
  id: "shelf",
  operations: [
    define("shelf.create@1", "Save a new private note", fields, (ctx, note) => {
      const { member, kind } = ctx.identity
      return receipt(ctx.put("notes", randomUUID(), 0, {
        ...note, updated: ctx.now, owner: member, source: kind, share: null,
      }))
    }, { effect: "write", authorize: ctx => ["agent", "person"].includes(ctx.identity.kind) }),
    define("shelf.list@1", "List your notes", {}, ctx => {
      const mine = []
      let after = ""
      for (;;) {
        const rows = ctx.list("notes", after, 200)
        for (const row of rows) if (row.value.owner === ctx.identity.actor) mine.push(summary(row))
        if (rows.length < 200) return mine.sort((a, b) => b.updated - a.updated)
        after = rows.at(-1).key
      }
    }, { authorize: ctx => ctx.identity.kind === "person" }),
    define("shelf.open@1", "Open one of your notes", item, (ctx, { key }) => {
      const row = read(ctx, key)
      return { ...summary(row), body: row.value.body }
    }, { authorize: owned }),
    define("shelf.edit@1", "Save a new private version and end the previous share", { ...version, ...fields },
      (ctx, { key, revision, title, body }) => receipt(ctx.put("notes", key, revision, {
        ...read(ctx, key).value, title, body, source: "person", updated: ctx.now, share: null,
      })), { effect: "write", authorize: owned }),
    define("shelf.share@1", "Allow one address for an hour or withdraw access",
      { ...version, email: address.nullable() }, (ctx, { key, revision, email }) => {
        const share = email ? { email, until: ctx.now + 3600_000 } : null
        return receipt(ctx.put("notes", key, revision, { ...read(ctx, key).value, share, updated: ctx.now }))
      }, { effect: "write", authorize: owned }),
    define("shelf.read-shared@1", "Read a shared note for the verified recipient", { ...item, email: address },
      (ctx, { key, email }) => {
        const row = read(ctx, key)
        const share = row?.value.share
        check(share && row.value.owner === ctx.identity.member && share.email === email && ctx.now < share.until, "not_shared", missing, 404)
        return { title: row.value.title, body: row.value.body, revision: row.revision, until: share.until }
      }, { authorize: ctx => ctx.identity.kind === "service" && ctx.identity.app === "bridge" }),
  ],
}

export const reader = {
  id: "reader",
  operations: [
    define("reader.open@1", "Read one note addressed to this account", item,
      async (ctx, { key }) => {
        const view = await ctx.invoke("access", { key })
        check(Number.isSafeInteger(view.until) && ctx.check() < view.until, "not_shared", missing, 404)
        return view
      }, { effect: "provider", cache: false }),
  ],
}

export function bindRecipient(portal, org, service, identify) {
  return portal.bind(org, "reader", "access", async ({ key }, identity) => {
    const account = await identify(identity)
    check(account?.verified === true && address.safeParse(account.email).success, "unverified", missing, 404)
    let result
    try {
      result = await service.call("shelf.read-shared@1", { key, email: account.email }, { signal: identity.signal })
    } catch (error) {
      check(error.status !== 404, "not_shared", missing, 404)
      check(false, "unreachable", "The shelf is offline. Try again later.", 503)
    }
    const current = await identify(identity)
    check(current?.verified === true && current.email === account.email, "unverified", missing, 404)
    return result
  }, { readOnly: () => true })
}
