import { createExtensionKit, type ExtensionPolicy } from "@openwork/types/extension-points"
import type { ToolPermissionFacts } from "../tool-permissions/dispatch.js"

export const { defineExtension, compose } = createExtensionKit<{
  "tool.permission": ExtensionPolicy<ToolPermissionFacts>
}>({ "tool.permission": "policy" })
