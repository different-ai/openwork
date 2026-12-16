import { createHash, randomBytes } from "node:crypto"

const TTL_MS = 10 * 60 * 1000
const HANDLE = /^mcp\.[A-Za-z0-9_-]{43}$/

type StateWriter = { save(id: string, value: string, expiresAt: Date): Promise<void> }
type StateReader = { read(id: string, now: Date): Promise<string | null> }
const digest = (state: string) => createHash("sha256").update(state).digest("hex")

export async function createExternalMcpOAuthState(signedState: string, store: StateWriter, now = new Date()): Promise<string> {
  const state = `mcp.${randomBytes(32).toString("base64url")}`
  await store.save(digest(state), signedState, new Date(now.getTime() + TTL_MS))
  return state
}

export async function resolveExternalMcpOAuthState(state: string, store: StateReader, now = new Date()): Promise<string | null> {
  if (!state.startsWith("mcp.")) return state
  if (!HANDLE.test(state)) return null
  return store.read(digest(state), now)
}
