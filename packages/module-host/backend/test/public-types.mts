// Typecheck the package a host application imports, including negative use cases.
import {
  describeBackend, generateClient, installBackend, protocol, remoteBackend,
  reviewInstallation, workerdBackend, type Backend, type Call, type Host, type Operator,
} from "@openwork/module-host/backend"

declare const service: { fetch(request: Request): Promise<Response> }
declare const host: Host
declare const approved: string
declare const token: string
const adapters: Backend[] = [
  remoteBackend({ origin: "https://example.invalid", token }),
  workerdBackend({ service, token }),
  {
    async describe() { return { protocol } },
    async invoke(call, { signal } = {}) { signal?.throwIfAborted(); return call.input },
  },
]
const active = adapters[0]!
const review = await describeBackend(active)
const source: string = generateClient(review.descriptor)
const plan = reviewInstallation(review.descriptor, {
  organizationId: "demo", installationId: "office", backend: "local",
  resources: { "storage.read": "notes" },
})
const policy: Operator = {
  backends: { local: active },
  resources: { notes: ({ permission, actor }) => permission === "storage.read" && actor.memberId === "alex" },
  enabled: actor => actor.organizationId === "demo",
  authorize: ({ input }) => input.id === "m1",
}
const release = await installBackend(host, plan, approved, policy)
release.uninstall()
declare const call: Call
// @ts-expect-error An asynchronous policy must not be accepted by the synchronous host.
policy.enabled = async () => true
// @ts-expect-error A raw credential is never a valid service binding.
policy.backends.local = "secret"
// @ts-expect-error Backend calls need a verified actor and permissions.
await active.invoke({ name: "getMeeting", input: { id: "m1" } })
// @ts-expect-error The actor is read-only.
call.actor.memberId = "next"
// @ts-expect-error The registry only accepts known resource capabilities.
plan.policy.resources["storage.admin"] = "all"
void source
