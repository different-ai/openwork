import { randomUUID } from "node:crypto"
import { z } from "zod"
import { check, Fault, fingerprint, id, operation, parse } from "../protocol.mjs"
import { wireValue } from "../source/wire-client.mjs"
import { actionFor, describeBackend, operationInput, reviewDescriptor, validated } from "./contract.mjs"

const scope = z.strictObject({
  organizationId: id,
  installationId: id,
  backend: id,
  resources: z.record(z.string(), id),
  tools: z.array(z.string()).max(128).default([]),
  reads: z.array(z.string()).max(128).default([]),
  delegate: z.strictObject({ memberId: id, actorId: id }).optional(),
})

// This second approval pins the operator's routing, subject and delegation.
// A descriptor hash by itself cannot approve a different tenant or binding.
export function reviewInstallation(descriptor, selection) {
  const review = reviewDescriptor(descriptor)
  let policy
  try { policy = parse(scope, wireValue(selection)) }
  catch { throw new Fault(400, "invalid_installation", "Check the installation and resource bindings.") }
  const { resources, delegate, tools, reads } = policy
  check(Object.keys(resources).length === review.permissions.length &&
    review.permissions.every(p => Object.hasOwn(resources, p)), "unapproved_resource")
  check(new Set(tools).size === tools.length && Boolean(delegate) === Boolean(tools.length) &&
    (!delegate || delegate.actorId !== delegate.memberId), "invalid_delegation")
  tools.sort()
  const grants = tools.map(name => {
    const fn = review.descriptor.functions.find(f => f.name === name)
    check(fn?.tool && fn.permissions.every(key => key === "storage.read" || key === "identity.read"), "unapproved_tool")
    return { source: review.descriptor.id, export: name, action: actionFor(review.descriptor.id, name) }
  })
  // Operator-certified reads always contact the backend, including retries.
  // Other operations may have effects. An uncertain dispatch must be reconciled.
  check(new Set(reads).size === reads.length && reads.every(name => {
    const fn = review.descriptor.functions.find(f => f.name === name)
    return fn && fn.permissions.every(key => key.endsWith(".read"))
  }), "invalid_read")
  policy.reads = [...new Set([...reads, ...tools])].sort()
  const digest = fingerprint(["installation:1", review.digest, policy])
  return {
    descriptor: review.descriptor, descriptorDigest: review.digest, policy, digest,
    actions: review.actions, agentActions: grants.map(grant => grant.action),
    grants,
  }
}

function actorOf(subject) {
  return Object.freeze({
    organizationId: subject.org, installationId: subject.app,
    memberId: subject.member, actorId: subject.actor, kind: subject.kind,
  })
}

function allows(rule, context) {
  try {
    const result = rule(context)
    // The host revalidates synchronously, including inside SQLite transactions.
    // A promise must never count as permission or escape as an unhandled rejection.
    if (result instanceof Promise) result.catch(() => {})
    return result === true
  } catch { return false }
}

export async function installBackend(host, proposal, approvedDigest, operator) {
  const plan = reviewInstallation(proposal.descriptor, proposal.policy)
  const { descriptor, policy, digest } = plan
  check(digest === approvedDigest, "review_changed", "Approve the current installation and source.", 409)
  const { organizationId, installationId, delegate, tools } = policy
  const { enabled, authorize, resources, backends, signal } = operator
  check(typeof enabled === "function" && typeof authorize === "function", "policy_missing")
  check(backends && Object.hasOwn(backends, policy.backend), "binding_missing")
  const backend = backends[policy.backend]
  check(typeof backend?.describe === "function" && typeof backend.invoke === "function", "binding_missing")
  const describe = backend.describe
  const invoke = backend.invoke
  const guards = new Map()
  for (const binding of Object.values(policy.resources)) {
    check(resources && Object.hasOwn(resources, binding) && typeof resources[binding] === "function", "binding_missing")
    guards.set(binding, resources[binding])
  }
  let active = true
  function bound() {
    return active && operator.backends === backends &&
      Object.hasOwn(backends, policy.backend) && backends[policy.backend] === backend &&
      backend.describe === describe && backend.invoke === invoke &&
      operator.resources === resources && operator.enabled === enabled && operator.authorize === authorize
  }
  async function sameRelease(signal) {
    check(bound(), "binding_changed")
    let current
    try { current = await describeBackend(backend, { signal }) }
    catch (error) {
      if (error?.code === "invalid_descriptor") active = false
      throw error
    }
    check(bound(), "binding_changed")
    if (current.digest !== plan.descriptorDigest) active = false
    check(active, "review_changed", "The backend changed. Review it again.", 409)
  }
  // Registration is an operator action. There is no discovery from a URL
  // supplied by an extension, an agent or a caller.
  await sameRelease(signal)
  const owner = "rpc-" + descriptor.id
  // Fresh scope and private dispatch channel per activation. Reinstalling
  // identical bytes must not reactivate a previously issued credential.
  const marker = "backend-" + randomUUID() + ".use@1"
  const channel = "backend-" + randomUUID()
  const installed = fn => {
    const action = actionFor(descriptor.id, fn.name)
    const tool = tools.includes(fn.name)
    function available(identity) {
      if (!bound() || identity.org !== organizationId || identity.app !== installationId) return false
      if (identity.kind === "agent") {
        if (!tool || delegate?.memberId !== identity.member || delegate?.actorId !== identity.actor) return false
      } else if (identity.kind !== "person" || identity.actor !== identity.member) return false
      const actor = actorOf(identity)
      if (!allows(enabled, actor)) return false
      return fn.permissions.every(permission => {
        const key = policy.resources[permission]
        return Object.hasOwn(resources, key) && resources[key] === guards.get(key) &&
          allows(guards.get(key), { actor, permission, name: fn.name, digest })
      })
    }
    function canCall(identity, input) {
      return available(identity) && allows(authorize, {
        actor: actorOf(identity), name: fn.name, input: structuredClone(input), digest,
      })
    }
    const op = operation(action, fn.name, operationInput(fn.input), async (ctx, input) => {
      await sameRelease(ctx.signal)
      ctx.check()
      const result = await ctx.invoke(channel, {
        protocol: descriptor.protocol, id: descriptor.id, revision: descriptor.revision,
        name: fn.name, input, requestId: ctx.request, actor: actorOf(ctx.identity), permissions: fn.permissions,
      })
      ctx.check()
      return validated(fn.output, result, true)
    }, {
      // Cached remote results could outlive the backend's record permissions.
      effect: "provider", visibility: "external", requiresRequest: true, cache: false,
      authorize: (ctx, input) => canCall(ctx.identity, input),
    })
    return {
      ...op, revision: digest,
      discover(identity, allowed, memberActions) {
        return allowed.includes(marker) && available(identity) &&
          (identity.kind !== "agent" || (memberActions.includes(action) && memberActions.includes(marker)))
      },
      description: {
        ...op.description, source: descriptor.id, export: fn.name, schema: fn.input, output: fn.output,
        tool, ...(tool && { toolDescription: fn.description }),
      },
    }
  }
  const operations = descriptor.functions.map(installed)
  const remove = host.register({ id: owner, operations })
  let unbind
  try {
    unbind = host.bind(organizationId, owner, channel, (call, { signal }) => invoke.call(backend, call, { signal }), {
      readOnly: call => policy.reads.includes(call.name),
    })
  } catch (error) {
    remove()
    throw error
  }
  function uninstall() {
    active = false
    remove()
    unbind()
  }
  return Object.freeze({
    actions: Object.freeze([...plan.actions, marker]),
    agentActions: Object.freeze(plan.agentActions.length ? [...plan.agentActions, marker] : []),
    grants: Object.freeze(plan.grants.map(grant => Object.freeze(grant))),
    uninstall,
  })
}
