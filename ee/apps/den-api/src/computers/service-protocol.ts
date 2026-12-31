import { createHash } from "node:crypto"
import { actionFor, reviewDescriptor, type Call, type WorkspaceView } from "@openwork/module-host/backend"
import { extensionManifest, type ExtensionManifest } from "@openwork/types/extensions"
import { z } from "zod"

export type ComputerScope = { organizationId: string; extensionId: string; digest: string }
export type ComputerCall = Call & { workspace: WorkspaceView }
export type ComputerJob = { id: string; call: ComputerCall }
export type ComputerReply = { id: string; result: unknown } | { id: string; error: "unavailable" }

export const MAX_COMPUTER_CONTROL_BYTES = 16_384
const collectionName = /^[a-z][a-z0-9-]{0,47}$/
const bindingName = /^computer-[a-f0-9]{48}$/

function validControlJson(value: unknown): boolean {
  let nodes = 0
  let text = 0
  function checkText(s: string) {
    text += s.length
    return text <= MAX_COMPUTER_CONTROL_BYTES && !/[\ud800-\udfff]/u.test(s)
  }
  function check(item: unknown, depth: number): boolean {
    if (++nodes > 4096 || depth > 32) return false
    if (item === null || typeof item === "boolean") return true
    if (typeof item === "number") return Number.isFinite(item)
    if (typeof item === "string") return checkText(item)
    if (typeof item !== "object") return false
    const proto: unknown = Object.getPrototypeOf(item)
    function checkField(key: string | number) {
      const field = Object.getOwnPropertyDescriptor(item, key)
      const data: unknown = field?.value
      return !!field?.enumerable && Object.hasOwn(field, "value") && check(data, depth + 1)
    }
    if (Array.isArray(item)) {
      if (proto !== Array.prototype || item.length > 4096 || Reflect.ownKeys(item).length !== item.length + 1) return false
      for (let i = 0; i < item.length; i++) if (!checkField(i)) return false
      return true
    }
    return (proto === Object.prototype || proto === null) && Reflect.ownKeys(item).every(key =>
      typeof key === "string" && key.length > 0 && key.length <= 128 && !/[\u0000-\u001f]/.test(key) &&
      !Object.hasOwn(Object.prototype, key) && key !== "prototype" && key !== "toJSON" && checkText(key) && checkField(key))
  }
  return check(value, 0) && Buffer.byteLength(JSON.stringify(value), "utf8") <= MAX_COMPUTER_CONTROL_BYTES
}

export const computerControlJson = z.custom<unknown>(validControlJson)

export const exchangeSchema = z.strictObject({
  organizationId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_:-]{0,95}$/),
  extensionId: extensionManifest.shape.id,
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  reply: z.union([
    z.strictObject({ id: z.uuidv4(), result: computerControlJson }),
    z.strictObject({ id: z.uuidv4(), error: z.literal("unavailable") }),
  ]).optional(),
})

export function computerBinding(organizationId: string, extensionId: string, token: string): string {
  const digest = createHash("sha256").update(`openwork.computer.v1\n${organizationId}\n${extensionId}\n${token}`, "utf8").digest("hex")
  return `computer-${digest.slice(0, 48)}`
}

export function isComputerBinding(value: string | undefined): boolean {
  return value !== undefined && bindingName.test(value)
}

export function computerFunctions(release: ExtensionManifest): { name: string; collection: string; action: string }[] {
  function invalid(): never {
    throw new Error("Invalid computer service declaration.")
  }
  const { backend, workspacePermissions } = release
  if (!backend || !isComputerBinding(backend.binding) || backend.provides || release.permissions.length ||
      !workspacePermissions?.includes("workspace.read") || !workspacePermissions.includes("workspace.write")) return invalid()
  const { descriptor, permissions, tools } = reviewDescriptor(backend.descriptor)
  if (descriptor.id !== release.id || permissions.length || tools.length) return invalid()
  return descriptor.functions.map(({ name, input }) => {
    const { collection, workspaceId } = input.properties
    if (!input.required.includes("workspaceId") || !workspaceId || !("type" in workspaceId) || workspaceId.type !== "string" ||
        !input.required.includes("collection") || !collection || !("const" in collection) ||
        typeof collection.const !== "string" || !collectionName.test(collection.const)) return invalid()
    return { name, collection: collection.const, action: actionFor(descriptor.id, name) }
  })
}

export function scopeKey({ organizationId, extensionId, digest }: ComputerScope): string {
  return JSON.stringify([organizationId, extensionId, digest])
}
