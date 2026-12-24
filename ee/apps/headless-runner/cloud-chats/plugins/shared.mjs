import modelToolResults from "@openwork/agent-rules/plugins/model-tool-results"
import visibleReasoning from "@openwork/agent-rules/plugins/openwork-visible-reasoning-v2"
import { Plugin } from "@opencode/plugin"

export function sharedPlugin(definition) {
  return Plugin.define(definition)
}

export function sharedPlugins() {
  return [sharedPlugin(visibleReasoning), sharedPlugin(modelToolResults)]
}
