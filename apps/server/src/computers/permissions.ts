import { z } from "zod";
import { computerToolSchemas, type SandboxToolName } from "../sandbox-tool-host.js";
import type { NativeRunInput } from "./native-chat.js";
import { shellPermissions } from "./shell-permissions.js";
import { nativeShellResources } from "./native-policy.js";

const requestSchema = z.object({ action: z.string(), resources: z.array(z.string()), save: z.array(z.string()), confirm: z.boolean().optional() });
type PermissionRequest = z.infer<typeof requestSchema>;
export const computerPermissionsSchema = z.object({
  bindingId: z.string(), label: z.string(), native: z.literal(true).optional(),
  nativeInspection: z.literal(true).optional(), approvalNonce: z.uuid().optional(), autoRevision: z.uuid().optional(), accessVersion: z.string().optional(),
  fileCommand: z.string().optional(),
  requests: z.array(requestSchema).min(1),
});
export type ComputerPermissions = z.infer<typeof computerPermissionsSchema>;

export const nativeChatSandboxConflict = "Native shell is unavailable while OpenWork Sandbox is on or required. Nothing ran.";

export function nativeShellPermissionRequest({ command, workdir }: NativeRunInput, platform?: string): PermissionRequest {
  const resources = nativeShellResources(platform, command);
  if (workdir !== undefined) resources.push(`Working directory: ${JSON.stringify(workdir)}`);
  return { action: "shell", resources, save: [], confirm: true };
}

export function computerPermissionRequests(tool: SandboxToolName, translated: unknown): PermissionRequest[] {
  switch (tool) {
    case "shell": return [shellPermissions(computerToolSchemas.shell.parse(translated).command)];
    case "write":
    case "edit":
    case "read": {
      const { path, filePath } = computerToolSchemas[tool].parse(translated);
      return [{ action: tool === "read" ? "read" : "edit", resources: [z.string().parse(path ?? filePath)], save: ["*"] }];
    }
    case "glob":
    case "grep": return [{ action: tool, resources: [computerToolSchemas[tool].parse(translated).pattern], save: ["*"] }];
  }
}
