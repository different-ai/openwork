import { z } from "zod"
import { check, id, parse, name, issueSecret, digest, fingerprint, json } from "./protocol.mjs"

const actions = z.array(name).max(512)
const organization = z.strictObject({
  active: z.boolean().default(true),
  defaults: actions.default([]),
  reviewers: z.array(id).default([]),
  permitted: actions,
  hours: z.strictObject({ from: z.int().min(0).max(23), until: z.int().min(1).max(24) }).optional(),
  required: z.record(name, z.array(id)).default({}),
  rules: z.record(id, z.json()).default({}),
})
const account = z.strictObject({
  kind: z.enum(["person", "agent", "service", "hook"]),
  member: id,
  active: z.boolean().default(true),
  allowed: actions,
})
const install = z.strictObject({ active: z.boolean(), allowed: actions })
const request = z.strictObject({
  org: id, actor: id, app: id, actions: actions, ttl: z.int().positive().max(86_400_000).default(900_000),
  exact: z.strictObject({ action: name, input: z.json(), request: id }).optional(),
})

export function authority(store, clock) {
  const { read, configure, db } = store
  const set = (type, schema, org, key, input) => {
    const data = parse(schema, input)
    const old = read(type, parse(id, org), parse(id, key))
    if (old) {
      const { revision, ...fields } = old
      if (json(fields) === json(data)) return revision
    }
    return configure(type, org, key, data)
  }
  function team(org) {
    const settings = read("team", org, org)
    check(settings?.active, "organization_inactive")
    return settings
  }
  function principal(org, actor, app) {
    const profile = read("member", org, actor)
    const installation = read("app", org, app)
    check(profile?.active && installation?.active, "revoked")
    const owner = read("member", org, profile.member)
    check(owner?.active && owner.kind === "person", "member_inactive")
    return { profile, installation, owner }
  }
  function version(profile, owner) { return profile.revision + "/" + owner.revision }
  function issue(input) {
    const { org, actor, app, actions, ttl, exact } = parse(request, input)
    const settings = team(org)
    const { profile, installation, owner } = principal(org, actor, app)
    check(actions.length && actions.every(scope => profile.allowed.includes(scope)
      && installation.allowed.includes(scope) && settings.permitted.includes(scope)), "excess_authority")
    if (exact) check(actions.length === 1 && exact.action === actions[0], "invalid_delegation")
    const secret = issueSecret()
    db.prepare("INSERT INTO credentials VALUES(?,?,?,?,?,?,?,?,?)").run(digest(secret), org, actor, app,
      version(profile, owner), installation.revision, json(actions), clock() + ttl, exact ? fingerprint(exact) : null)
    return secret
  }
  function resolve(secret, action, input, requestId, identify) {
    const token = typeof secret === "string" && secret.length === 43
      && db.prepare("SELECT * FROM credentials WHERE token=?").get(digest(secret))
    const now = clock()
    check(token && now < token.expires, "invalid_credential", "Sign in again.", 401)
    const { org, actor, app } = token
    const settings = team(org)
    const { profile, installation, owner } = principal(org, actor, app)
    check(token.memberVersion === version(profile, owner) && token.appVersion === installation.revision, "grant_retired")
    const identity = Object.freeze({ org, actor, app, member: profile.member, kind: profile.kind })
    identify?.(identity)
    const hours = settings.hours
    if (hours) {
      const hour = new Date(now).getUTCHours()
      check(hours.from <= hour && hour < hours.until, "outside_hours", "Access is closed at this time.")
    }
    const allowed = JSON.parse(token.scopes).filter(scope => settings.permitted.includes(scope)
      && installation.allowed.includes(scope) && profile.allowed.includes(scope))
    if (action) {
      check(allowed.includes(action), "missing_permission")
      if (token.exact) check(token.exact === fingerprint({ action, input, request: requestId }), "wrong_delegation")
    }
    return {
      settings, allowed, memberActions: owner.allowed, now, expires: token.expires,
      generation: fingerprint([settings.revision, token.memberVersion, token.appVersion]),
      identity,
    }
  }
  return {
    resolve, issue,
    organization: (org, input) => set("team", organization, org, org, input),
    account(org, actor, input) {
      if (input.kind === "person") check(actor === input.member, "wrong_member")
      return set("member", account, org, actor, input)
    },
    install(org, app, input = {}) {
      const settings = team(org)
      const data = parse(install, { active: true, allowed: settings.defaults, ...input })
      check(!data.active || data.allowed.every(action => settings.permitted.includes(action)), "excess_authority")
      return set("app", install, org, app, data)
    },
    propose(secret, app, allowed) {
      const { identity, settings } = resolve(secret)
      const { org, member } = identity
      check(identity.kind === "person", "human_required")
      const scopes = parse(actions, allowed ?? settings.defaults)
      check(scopes.every(action => settings.permitted.includes(action)), "excess_authority")
      const draft = { author: member, allowed: scopes, base: read("app", org, app)?.revision ?? 0, state: "pending" }
      return { ...draft, revision: configure("pending", org, parse(id, app), draft) }
    },
    review(secret, app, revision, approve) {
      const { identity, settings } = resolve(secret)
      const { org, member } = identity
      const draft = read("pending", org, parse(id, app))
      check(settings.reviewers.includes(member) && identity.kind === "person" && draft?.author !== member, "independent_review")
      check(draft && draft.revision === revision && draft.state === "pending" && draft.base === (read("app", org, app)?.revision ?? 0),
        "review_changed", "Review the latest request.", 409)
      check(draft.allowed.every(action => settings.permitted.includes(action)), "excess_authority")
      check(typeof approve === "boolean", "invalid")
      configure("pending", org, app, { state: approve ? "approved" : "declined", reviewer: member })
      if (approve) return set("app", install, org, app, { active: true, allowed: draft.allowed })
    },
    revoke: secret => db.prepare("DELETE FROM credentials WHERE token=?").run(digest(secret)).changes > 0,
  }
}
