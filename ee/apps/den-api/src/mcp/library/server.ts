import { McpServer } from "@modelcontextprotocol/server"
import type { LibraryToolContext } from "./context.js"
import { registerLibrarySkillTools } from "./skill-tools.js"
import { registerLibraryWorkflowTools } from "./workflow-tools.js"
import { registerLibraryWorkspaceTool } from "./workspace-tool.js"

export function createLibraryMcpServer(context: LibraryToolContext): McpServer {
  const server = new McpServer({
    name: "openwork-library",
    version: "1.0.0",
    title: "OpenWork Library",
    description: "Read workspace details, skills and saved workflow results in OpenWork.",
  }, { capabilities: { tools: { listChanged: false } } })

  registerLibraryWorkspaceTool(server, context)
  registerLibrarySkillTools(server, context)
  registerLibraryWorkflowTools(server, context)
  return server
}
