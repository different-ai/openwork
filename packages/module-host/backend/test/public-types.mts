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
const active = adapters[0]
if (!active) throw new Error("At least one backend must be configured.")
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
void source
