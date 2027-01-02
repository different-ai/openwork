import { z } from "zod"

export const workspaceProtocol = "openwork.workspace.v1"
export const workspaceFrameLimit = 1536
export const workspaceWake = z.strictObject({
  v: z.literal(1), type: z.literal("check"), challenge: z.uuidv4(),
})
export const workspaceAck = z.strictObject({
  v: z.literal(1), type: z.literal("ack"), proof: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/).max(1280),
})
export const liveRead = z.strictObject({
  v: z.literal(1),
  challenge: z.uuidv4().optional(),
  connection: z.uuidv4().optional(),
  editing: z.uuidv4().optional(),
  typing: z.boolean().optional(),
  known: z.strictObject({
    revision: z.int().positive().max(0xffff_ffff),
    layout: z.string().regex(/^[a-f0-9]{64}$/),
    presence: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).optional(),
})
export const liveSession = z.strictObject({
  v: z.literal(1),
  url: z.string().max(512).refine(raw => {
    let url: URL
    try { url = new URL(raw) } catch { return false }
    return !url.username && !url.password && !url.search && !url.hash && url.pathname === "/v1/workspace" &&
      (url.protocol === "wss:" || url.protocol === "ws:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))
  }),
  proof: workspaceAck.shape.proof,
  until: z.int().positive().optional(),
})
export type LiveRead = z.infer<typeof liveRead>
export type LiveSession = z.infer<typeof liveSession>
export type WorkspaceWake = z.infer<typeof workspaceWake>
