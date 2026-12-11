import { createHash } from "node:crypto"

const MAX_TOOL_NAME_LENGTH = 64
const invalidCharacter = /[^a-zA-Z0-9_-]/

export function createToolNameAliases(declared: readonly string[], other: readonly string[]) {
  const names = [...new Set([...declared, ...other])]
  const reserved = new Set(names.filter((name) => name.length > 0 && name.length <= MAX_TOOL_NAME_LENGTH && !invalidCharacter.test(name)))
  const aliases = new Map<string, string>()
  for (const name of names.sort()) {
    if (reserved.has(name)) continue
    const base = name.replace(/[^a-zA-Z0-9_-]/g, "_") || "t_"
    let alias = base
    for (let attempt = 0; alias.length > MAX_TOOL_NAME_LENGTH || reserved.has(alias); attempt++) {
      const suffix = `_${createHash("sha256").update(JSON.stringify([name, attempt])).digest("hex").slice(0, 12)}`
      alias = base.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length) + suffix
    }
    aliases.set(name, alias)
    reserved.add(alias)
  }
  const originals = new Map<string, string>()
  for (const name of declared) {
    const alias = aliases.get(name)
    if (alias !== undefined) originals.set(alias, name)
  }
  return { toWire: (name: string) => aliases.get(name) ?? name, originals }
}
