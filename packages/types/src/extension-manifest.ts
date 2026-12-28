import { z } from "zod"

const name = z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)
const title = z.string().trim().min(1).max(80)
export const revision = z.number().int().nonnegative().max(4294967294)
export const extensionTool = z.strictObject({
  name, title,
  operation: z.enum(["text", "audio", "image"]),
  model: z.string().regex(/^gwm_[a-z0-9_]{1,160}$/),
  backend: z.boolean().optional(),
})
export const extensionViews = z.strictObject({
  composer: z.literal("combined").optional(),
  library: z.literal("compact").optional(),
  artifacts: z.literal("gallery").optional(),
  session: z.strictObject({
    title,
    layout: z.enum(["mixer", "rooms"]),
    items: z.array(z.union([
      z.strictObject({ label: title, command: z.string().trim().min(1).max(160) }),
      z.strictObject({ label: title, toggle: name }),
    ])).min(1).max(8),
  }).optional(),
})
const manifest = z.strictObject({
  id: name,
  release: z.string().regex(/^[\w.-]{1,64}$/),
  endpoint: z.strictObject({
    connectionId: z.string().regex(/^emc_[a-z0-9]{26}$/),
    publicKey: z.string().regex(/^[\w-]{59}$/),
    destination: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).optional(),
  attachments: z.enum(["deny", "remote"]).optional(),
  views: extensionViews.optional(),
  tools: z.array(extensionTool).max(12).optional(),
})
export const extensionSet = z.array(manifest).max(16).superRefine((items, ctx) => {
  const keys = new Set<string>()
  function unique(key: string) {
    if (keys.has(key)) ctx.addIssue({ code: "custom", message: `Conflicting contribution: ${key}` })
    keys.add(key)
  }
  for (const item of items) {
    unique(`id:${item.id}`)
    for (const slot of Object.keys(item.views ?? {})) unique(`view:${slot}`)
    for (const tool of item.tools ?? []) unique(`tool:${tool.name}`)
    const switches = item.views?.session?.items.filter(entry => "toggle" in entry) ?? []
    for (const entry of switches) unique(`toggle:${entry.toggle}`)
    if ((switches.length || item.attachments === "remote" || item.tools?.some(tool => tool.backend)) && !item.endpoint) {
      ctx.addIssue({ code: "custom", message: "This contribution requires a paired endpoint" })
    }
    if (item.tools?.some(tool => tool.operation !== "text" && tool.backend)) {
      ctx.addIssue({ code: "custom", message: "Only text can be sent to a backend" })
    }
  }
})
export type InstalledExtension = z.infer<typeof manifest>
export type ExtensionViews = z.infer<typeof extensionViews>
export const extensionChange = z.strictObject({ expectedRevision: revision.max(4294967293), extensions: extensionSet })
export const extensionSwitch = z.strictObject({ revision, toggle: name, value: z.boolean().optional() })
export const extensionRun = z.strictObject({
  revision, tool: name, prompt: z.string().trim().min(1).max(8192),
  wavBase64: z.string().max(1_280_060).optional(),
})
export const extensionResult = z.strictObject({
  extension: name, revision, tool: name, requestId: z.string().max(160).nullable(),
  output: z.discriminatedUnion("type", [
    z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(32000) }),
    z.strictObject({ type: z.literal("image"), mimeType: z.literal("image/png"), contentBase64: z.string().min(1).max(8_000_000) }),
  ]),
})
