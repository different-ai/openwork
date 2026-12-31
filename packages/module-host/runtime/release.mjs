import { reviewDescriptor } from "../backend/contract.mjs"
import { typeOf } from "../backend/generate.mjs"
export { parseJSON } from "../backend/wire-json.mjs"

export function checkBackend(release) {
  if (!release.backend) return
  const reviewed = reviewDescriptor(release.backend.descriptor)
  if (reviewed.descriptor.id !== release.id ||
      reviewed.permissions.length !== release.permissions.length ||
      reviewed.permissions.some(key => !release.permissions.includes(key))) {
    throw new Error("Match the backend identity and exact resource permissions.")
  }
  if (release.backend.provides?.functions?.some(name => !reviewed.descriptor.functions.some(fn => fn.name === name))) {
    throw new Error("Publish only declared backend functions.")
  }
  if (release.backend.local?.agentTools?.some(name => !reviewed.descriptor.functions.some(fn => fn.name === name && fn.tool === true))) {
    throw new Error("Publish only declared tool functions as local agent tools.")
  }
  return reviewed
}

export function declarations(release, sharedOnly = false) {
  const backend = checkBackend(release)
  if (!backend) throw new Error("Include a reviewed backend to generate a client.")
  const definitions = (id, functions) => [
    'declare module "' + id + '" {',
    ...functions.map(fn =>
      "  export function " + fn.name + "(input: " + typeOf(fn.input) +
      ", options?: { request?: string | undefined, signal?: AbortSignal | undefined }): Promise<" +
      typeOf(fn.output) + ">"),
    "}\n",
  ].join("\n")
  if (!sharedOnly) return definitions("openwork:backend", backend.descriptor.functions)
  const shared = backend.descriptor.functions.filter(fn => release.backend.provides?.functions?.includes(fn.name))
  return definitions("openwork:service/" + release.id, shared)
}
