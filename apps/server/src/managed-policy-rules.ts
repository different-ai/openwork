import { z } from "zod";

export const managedPolicyActionSchema = z.enum([
  "sync", "shell", "terminal", "saved_command", "file_write", "engine_config", "browser_external",
  "model", "webfetch", "websearch", "browser", "extensions", "settings", "provider", "workspace",
]);
export type ManagedPolicyAction = z.infer<typeof managedPolicyActionSchema>;

export type EnginePermissionRule = { action: string; resource: string; effect: "allow" | "deny" };
