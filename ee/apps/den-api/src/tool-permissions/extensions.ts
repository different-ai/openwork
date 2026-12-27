import type { ExtensionPolicy } from "@openwork/types/extension-points"
import type { ToolPermissionFacts } from "./dispatch.js"
import installed from "../mods/installed.js"

export const operatorToolPolicies: readonly ExtensionPolicy<ToolPermissionFacts>[] = installed.get("tool.permission")
