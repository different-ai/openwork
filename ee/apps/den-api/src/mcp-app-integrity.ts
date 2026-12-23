import { createHash } from "node:crypto"

export function digest(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`
}

export function sourceDigest(input: { compilerVersion: string; reactSource: string; cssSource: string; title: string; description: string | null }): string {
  return digest(JSON.stringify([
    "mcp-app", input.compilerVersion, input.reactSource, input.cssSource, input.title, input.description,
  ]))
}
