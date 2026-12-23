import type { CallToolResult, McpServer } from "@modelcontextprotocol/server"
import { and, eq, isNull } from "@openwork-ee/den-db/drizzle"
import { AuthUserTable, MemberTable } from "@openwork-ee/den-db/schema"
import { z } from "zod"
import { db } from "../../db.js"
import type { LibraryToolContext } from "./context.js"

const workspaceOutputSchema = z.strictObject({
  organization: z.strictObject({ id: z.string().max(64), name: z.string().max(255) }),
  member: z.strictObject({ displayName: z.string().max(255), role: z.string().max(255) }),
})

export function registerLibraryWorkspaceTool(server: McpServer, context: LibraryToolContext): void {
  server.registerTool("get_workspace", {
    title: "Current workspace",
    description: "Returns the OpenWork workspace and the signed-in member's name and role.",
    inputSchema: z.strictObject({}),
    outputSchema: workspaceOutputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (): Promise<CallToolResult> => {
    const [actor, [profile]] = await Promise.all([
      context.loadActor(),
      db.$primary.select({ displayName: AuthUserTable.name })
        .from(MemberTable)
        .innerJoin(AuthUserTable, eq(AuthUserTable.id, MemberTable.userId))
        .where(and(
          eq(MemberTable.id, context.member.orgMembershipId),
          eq(MemberTable.organizationId, context.organizationId),
          eq(MemberTable.userId, context.userId),
          isNull(MemberTable.removedAt),
        )).limit(1),
    ])
    if (!actor || !profile) {
      return {
        isError: true,
        content: [{ type: "text", text: "This connection does not have access to an active OpenWork workspace." }],
      }
    }

    const { organization, currentMember } = actor.organizationContext
    const payload: z.infer<typeof workspaceOutputSchema> = {
      organization: { id: organization.id, name: organization.name },
      member: { displayName: profile.displayName, role: currentMember.role },
    }
    return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload }
  })
}
