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
export const nativeChatShellOnly = "This chat uses Native shell. Use shell for foreground commands or runs_on for file and background jobs. Nothing ran.";
export const nativeShellReadOnly = "Native shell is not available in read-only mode. Nothing ran.";

export const nativeChatTargetSchema = z.strictObject({
  id: nativeChatDeviceIdSchema,
  label: z.string().min(1),
  platform: z.string().min(1),
  grantId: nativeChatGrantIdSchema,
  extended: z.literal(true).optional(),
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
const extendedTimeout = z.int().min(1).max(600_000);
const sessionAction = z.enum(["start", "resume", "close"]);
export const nativeChatRunInputSchema = z.strictObject({
  ...nativeShellFields, timeoutMs: extendedTimeout,
  fileTask: z.enum(["search", "edit"]).optional(),
  session: z.strictObject({ key: z.string().regex(/^[a-f0-9]{64}$/), action: sessionAction }).optional(),
});
export type NativeRunInput = z.infer<typeof nativeChatRunInputSchema>;

const nativeShellInput = z.strictObject({
  ...nativeShellFields,
  timeout: timeoutMsSchema.default(maxTimeoutMs),
  background: z.literal(false).optional(),
});
const absoluteFile = nativeShellFields.workdir.unwrap();
const fileText = z.string().max(3_000).refine(value => !value.includes("\0"));
export const computerJobSchema = z.strictObject({
  computer: z.string().min(1).max(256).describe("Exact target ID from runs_on. Use native:… only for a native shell."),
  ...nativeShellFields,
  command: nativeShellFields.command.optional(),
  readFile: nativeShellFields.workdir.describe("Read a text file by absolute path instead of sending a command."),
  searchFile: z.strictObject({ path: absoluteFile, text: fileText.min(1).regex(/^[^\r\n]+$/) }).optional().describe("Find literal text in one UTF-8 file by absolute path."),
  editFile: z.strictObject({ path: absoluteFile, oldString: fileText.min(1), newString: fileText }).optional().describe("Replace exactly one literal match in a UTF-8 file."),
  session: sessionAction.optional().describe("Only when requested, with Full access: start or resume a private shell in this chat, or close it without a command. Idle timeout 5 minutes."),
  timeout: extendedTimeout.optional().describe("Milliseconds. Defaults to 120000. Native background jobs can request up to 600000 on an updated host."),
  background: z.boolean().optional().describe("Native command only. Return a run ID to follow or cancel in this chat."),
}).refine(job => {
  const files = [job.readFile, job.searchFile, job.editFile].filter(Boolean);
  if (files.length) return files.length === 1 && !job.command && !job.workdir && !job.background && !job.timeout && !job.session;
  if (job.session === "close") return !job.command && !job.workdir && !job.background && !job.timeout;
  return !!job.command && !(job.session && job.workdir) && (job.background || (job.timeout ?? 0) <= maxTimeoutMs);
}, "Choose one operation per computer. Only background commands can exceed 120 seconds.");
export const computerRunQuery = z.strictObject({ id: z.uuid(), cancel: z.boolean().optional() });
export const computerChangeSchema = z.strictObject({
  computer: z.string().min(1).max(256),
  renameTo: z.string().trim().min(1).max(80).regex(/^[^\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]+$/u).optional(),
}).refine(({ computer, renameTo }) => renameTo ? nativeChatDeviceIdSchema.safeParse(computer).success : !!nativeDeviceForBinding(computer));

export function nativeFileCommand(platform: string | undefined, path: string) {
  if (platform === "win32" && /^[a-z]:\\[^"%!<>|&*?^\p{Cc}]+$/iu.test(path)) return `type "${path}"`;
  if ((platform === "linux" || platform === "darwin") && path.startsWith("/")) return `/bin/cat '${path.replaceAll("'", "'\\''")}'`;
  throw new Error("Use a full local file path on the target computer. Nothing ran.");
}
export const nativeShellToolInput = z.toJSONSchema(z.strictObject({
  ...nativeShellFields,
  timeout: timeoutMsSchema.optional().describe("Foreground time limit in milliseconds. Defaults to 120000."),
}));

export function prepareNativeShell(readOnly: boolean | undefined, name: string, input: unknown): NativeRunInput {
  if (readOnly) throw new Error(nativeShellReadOnly);
  if (name !== "shell") throw new Error(nativeChatShellOnly);
  const parsed = nativeShellInput.safeParse(input);
  if (!parsed.success) throw new Error("Check the command, working directory and 120-second foreground limit. For background work, use a runs_on job. Nothing ran.");
  const { command, workdir, timeout } = parsed.data;
  return { command, ...(workdir === undefined ? {} : { workdir }), timeoutMs: timeout };
}

export function nativeChatApprovalId(revision: string, { command, workdir, timeoutMs }: NativeRunInput) {
  const fingerprint = createHash("sha256").update(JSON.stringify([command, workdir ?? null, timeoutMs])).digest("hex");
  return `${revision}:${fingerprint}`;
}
