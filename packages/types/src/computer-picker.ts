import { z } from "zod"
import { COMPUTER_REFUSAL_CODES } from "@openwork/types/den/computers"
import { REMOTE_DEVICE_PLATFORMS, REMOTE_DEVICE_PROVIDERS } from "@openwork/types/den/remote-devices"

/** A computer counts as recently active for this long after it was last used or seen. */
export const COMPUTER_RECENT_ACTIVITY_MS = 3 * 24 * 60 * 60_000

/** The computer the chat is typed on. Choosing it sends the chat's tools back here. */
export const THIS_COMPUTER_ID = "this-computer"
/** The sandbox OpenWork runs on this computer. */
export const LOCAL_SANDBOX_ID = "local-sandbox"
export const LOCAL_SANDBOX_PROVIDER = "microsandbox"

export const PICKER_COMPUTER_KINDS = ["this_computer", "desktop", "cloud_sandbox", "local_sandbox"] as const
export type PickerComputerKind = (typeof PICKER_COMPUTER_KINDS)[number]

export const PICKER_UNAVAILABLE_CODES = [...COMPUTER_REFUSAL_CODES, "offline", "connecting", "unsupported"] as const
export type PickerUnavailableCode = (typeof PICKER_UNAVAILABLE_CODES)[number]
export const PICKER_LOCK_CODES = ["local_sandbox", "local_sandbox_required"] as const
export type PickerLockCode = (typeof PICKER_LOCK_CODES)[number]
export const PICKER_SANDBOX_MODES = ["tools", "only"] as const
export type PickerSandboxMode = (typeof PICKER_SANDBOX_MODES)[number]

const timestampSchema = z.iso.datetime({ offset: true })
export const nativeApprovalSchema = z.enum(["ask", "reads", "auto", "full"])
export type NativeApproval = z.infer<typeof nativeApprovalSchema>
export const nativeAccessSchema = z.strictObject({
  mode: nativeApprovalSchema,
  duration: z.enum(["15m", "hour", "chat", "persistent"]),
  version: z.string().min(1).max(128),
})
export type NativeAccess = z.infer<typeof nativeAccessSchema>
export const nativePromptSchema = z.strictObject({
  id: z.uuid(),
  scope: z.string().length(64),
  computerId: z.string().startsWith("native:").max(256),
  version: nativeAccessSchema.shape.version,
  task: z.boolean(),
})
export const nativeDecisionSchema = z.strictObject({
  requestId: z.string().min(1).max(256).regex(/^[A-Za-z0-9_-]+$/),
  prompt: nativePromptSchema,
  mode: nativeApprovalSchema.exclude(["ask"]),
  duration: z.union([nativeAccessSchema.shape.duration, z.literal("task")]),
})
export type NativeDecision = z.infer<typeof nativeDecisionSchema>

/** One row of the list a person picks a computer from, whatever kind of computer it is. */
export const pickerComputerSchema = z.object({
  id: z.string().min(1).max(256),
  name: z.string(),
  kind: z.enum(PICKER_COMPUTER_KINDS),
  native: z.literal(true).optional(),
  accessMode: nativeApprovalSchema.optional(),
  taskMode: nativeApprovalSchema.optional(),
  accessVersion: z.string().optional(),
  accessPersistent: z.boolean().optional(),
  accessExpires: z.number().optional(),
  requiresReselection: z.literal(true).optional(),
  provider: z.enum([...REMOTE_DEVICE_PROVIDERS, LOCAL_SANDBOX_PROVIDER]),
  host: z.string().nullable(),
  platform: z.enum(REMOTE_DEVICE_PLATFORMS).nullable(),
  online: z.boolean(),
  lastActiveAt: timestampSchema.nullable(),
  lastInteractedAt: timestampSchema.nullable(),
  selectable: z.boolean(),
  unavailableReason: z.string().nullable(),
  unavailableCode: z.enum(PICKER_UNAVAILABLE_CODES).nullable().optional().catch(null),
  canAllowAccess: z.boolean().optional().catch(false),
})
export type PickerComputer = z.infer<typeof pickerComputerSchema>

export const sessionComputerStateSchema = z.object({
  status: z.enum(["off", "unavailable", "enabled"]),
  computers: z.array(pickerComputerSchema),
  selectedId: z.string().nullable(),
  lockedReason: z.string().nullable(),
  lockedCode: z.enum(PICKER_LOCK_CODES).nullable().optional().catch(null),
  sandboxMode: z.enum(PICKER_SANDBOX_MODES).nullable().optional().catch(null),
})
export type SessionComputerState = z.infer<typeof sessionComputerStateSchema>

export const sessionComputerSelectRequestSchema = z.strictObject({ computerId: z.string().min(1).max(256), access: nativeAccessSchema.optional() })
export type SessionComputerSelectRequest = z.infer<typeof sessionComputerSelectRequestSchema>

export const sessionComputerSelectResponseSchema = sessionComputerStateSchema.extend({
  selected: z.boolean(),
  message: z.string(),
})
export type SessionComputerSelectResponse = z.infer<typeof sessionComputerSelectResponseSchema>
