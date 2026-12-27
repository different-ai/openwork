import type { ExtensionPolicy } from "@openwork/types/extension-points"
import type { ToolPermissionFacts } from "./dispatch.js"

export const operatorToolPolicies: readonly ExtensionPolicy<ToolPermissionFacts>[] = []
