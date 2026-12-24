import assert from "node:assert/strict"
import test from "node:test"
import { z } from "zod"
import {
  CREATE_SKILL_TOOL_NAME,
  SKILL_MARKDOWN_MAX_CHARS,
  UPDATE_SKILL_TOOL_NAME,
  registerAgentSkillTools,
} from "../src/mcp/skill-created-app.js"

test("create_skill and update_skill keep skillMarkdown maxLength within Bedrock limit", () => {
  const registered = new Map<string, { inputSchema: z.ZodTypeAny }>()
  const fakeServer = {
    registerTool(name: string, config: { inputSchema: z.ZodTypeAny }) {
      registered.set(name, config)
    },
  }

  registerAgentSkillTools({
    server: fakeServer as never,
    create: async () => ({ ok: false, error: "noop", message: "noop" }),
    update: async () => ({ ok: false, error: "noop", message: "noop" }),
  })

  assert.equal(SKILL_MARKDOWN_MAX_CHARS, 1_000_000)

  for (const toolName of [CREATE_SKILL_TOOL_NAME, UPDATE_SKILL_TOOL_NAME]) {
    const tool = registered.get(toolName)
    assert.ok(tool, `expected ${toolName} to be registered`)
    const jsonSchema = z.toJSONSchema(tool.inputSchema) as {
      properties?: { skillMarkdown?: { maxLength?: number } }
    }
    const maxLength = jsonSchema.properties?.skillMarkdown?.maxLength
    assert.equal(maxLength, 1_000_000)
    assert.ok(maxLength <= 1_000_000)
  }
})
