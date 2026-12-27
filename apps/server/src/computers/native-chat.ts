import { createHash } from "node:crypto";
import { REMOTE_DEVICE_PLATFORMS } from "@openwork/types/den/remote-devices";
import { z } from "zod";

export type NativeRunResult = { output: string; truncated: boolean; exitCode: number };

export const nativeTargetPrefix = "native:";
const nativeShellSuffix = " · Native shell";
export const nativeChatDeviceIdSchema = z.string().length(30).regex(/^rdv_[0-7][0-9a-hjkmnp-tv-z]{25}$/);
export const nativeChatGrantIdSchema = z.uuid();
export const nativeChatPlatformSchema = z.enum(REMOTE_DEVICE_PLATFORMS);
export const nativeShellUnavailable = "Native shell access to that computer is no longer available. Use the computer picker to select it again. Nothing ran.";
export const nativeChatShellOnly = "This chat uses Native shell. Only foreground shell commands can run there. Use the computer picker to switch computers. Nothing ran.";
export const nativeShellReadOnly = "Native shell is not available in read-only mode. Nothing ran.";

export const nativeChatTargetSchema = z.strictObject({
  id: nativeChatDeviceIdSchema,
  label: z.string().min(1),
  platform: z.string().min(1),
  grantId: nativeChatGrantIdSchema,
});
export type NativeTarget = z.infer<typeof nativeChatTargetSchema>;

export function isNativeChatBinding(binding: { id: string; nativeGrantId?: string } | null): boolean {
  return !!binding && (binding.id.startsWith(nativeTargetPrefix) || binding.nativeGrantId !== undefined);
}

export function nativeDeviceForBinding(id: string) {
  if (!id.startsWith(nativeTargetPrefix)) return undefined;
  const deviceId = id.slice(nativeTargetPrefix.length);
  return nativeChatDeviceIdSchema.safeParse(deviceId).success ? deviceId : undefined;
}

export function nativeShellLabel(label: string) {
  return label.endsWith(nativeShellSuffix) ? label : `${label}${nativeShellSuffix}`;
}

const maxTimeoutMs = 120_000;
const nativeShellFields = {
  command: z.string().min(1).max(8_192).refine(value => value.trim().length > 0 && !value.includes("\0")),
  workdir: z.string().min(1).max(1_024).refine(value => value.trim().length > 0 && !/\p{Cc}/u.test(value)).optional(),
};
const timeoutMsSchema = z.int().min(1).max(maxTimeoutMs);
export const nativeChatRunInputSchema = z.strictObject({ ...nativeShellFields, timeoutMs: timeoutMsSchema });
export type NativeRunInput = z.infer<typeof nativeChatRunInputSchema>;

const nativeShellInput = z.strictObject({
  ...nativeShellFields,
  timeout: timeoutMsSchema.default(maxTimeoutMs),
  background: z.literal(false).optional(),
});
export const nativeShellToolInput = z.toJSONSchema(z.strictObject({
  ...nativeShellFields,
  timeout: timeoutMsSchema.optional().describe("Foreground time limit in milliseconds. Defaults to 120000."),
}));

export function prepareNativeShell(readOnly: boolean | undefined, name: string, input: unknown): NativeRunInput {
  if (readOnly) throw new Error(nativeShellReadOnly);
  if (name !== "shell") throw new Error(nativeChatShellOnly);
  const parsed = nativeShellInput.safeParse(input);
  if (!parsed.success) throw new Error("Native shell requires a valid command, working directory, and timeout and does not support background execution. Nothing ran.");
  const { command, workdir, timeout } = parsed.data;
  return { command, ...(workdir === undefined ? {} : { workdir }), timeoutMs: timeout };
}

export function nativeChatApprovalId(revision: string, { command, workdir, timeoutMs }: NativeRunInput) {
  const fingerprint = createHash("sha256").update(JSON.stringify([command, workdir ?? null, timeoutMs])).digest("hex");
  return `${revision}:${fingerprint}`;
}
