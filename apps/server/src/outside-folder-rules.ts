import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import type { EngineV2PermissionRule } from "./agent-permission-engine.js";

function outsideFolder(resource: string, effect: EngineV2PermissionRule["effect"]): EngineV2PermissionRule {
  return { action: "external_directory", resource: resource.replaceAll("\\", "/"), effect };
}

export function engineWorkingFolders(env: NodeJS.ProcessEnv): string[] {
  const data = join(env.XDG_DATA_HOME || join(env.HOME || homedir(), ".local", "share"), "opencode");
  return [
    join((process.platform === "win32" ? env.TEMP || env.TMP : env.TMPDIR || env.TMP || env.TEMP) || tmpdir(), "opencode"),
    join(data, "tool-output"),
    join(data, "shell"),
  ];
}

export type OutsideFolders = { workingFolders: readonly string[]; authorized: Record<string, unknown> };

export function outsideFolderRules(input: OutsideFolders): EngineV2PermissionRule[] {
  return [
    outsideFolder("*", "ask"),
    ...input.workingFolders.map((folder) => outsideFolder(join(folder, "*"), "allow")),
    ...Object.entries(input.authorized).flatMap(([resource, effect]) =>
      effect === "allow" || effect === "ask" || effect === "deny" ? [outsideFolder(resource, effect)] : []),
  ];
}
