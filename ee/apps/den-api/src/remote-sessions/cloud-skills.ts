import { isDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import type { listBuiltinSkillDescriptors } from "../mcp/builtin-skills.js"
import type { resolveMcpMemberIdentity } from "../mcp/external-capabilities.js"
import type { listAccessibleMarketplaceSkillDescriptors, RemoteSkillDescriptor } from "../mcp/marketplace-capabilities.js"
import { filterRemoteSkills, standardSkillMarkdown, type RemoteSkillSource } from "../mcp/skill-tools.js"
import type { readSkillFileBytes } from "../skill-file-blobs.js"
import { SKILL_FILE_MAX_BYTES, skillFilePathProblem, skillFileText } from "../skill-files.js"
import type { CloudActor } from "./cloud-actor.js"

const skillInput = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("list"), query: z.string().trim().max(200).optional() }),
  z.strictObject({
    action: z.literal("get"),
    name: z.string().trim().min(1).max(512),
    file: z.string().min(1).max(255).optional(),
  }),
])

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } })
}

function findSkill(skills: RemoteSkillDescriptor[], name: string) {
  const exactCapability = skills.find((skill) => skill.capability === name)
  if (exactCapability) return exactCapability
  const [match, duplicate] = skills.filter((skill) => skill.name === name)
  return duplicate ? undefined : match
}

export function createCloudChatSkills(deps: {
  resolveMember: typeof resolveMcpMemberIdentity
  builtinSkills: typeof listBuiltinSkillDescriptors
  marketplaceSkills: typeof listAccessibleMarketplaceSkillDescriptors
  readSource: (input: { organizationId: string; member: NonNullable<Awaited<ReturnType<typeof resolveMcpMemberIdentity>>>; skill: RemoteSkillDescriptor }) => Promise<RemoteSkillSource>
  readFile: typeof readSkillFileBytes
}) {
  return async function cloudChatSkills(actor: CloudActor, request: Request): Promise<Response> {
    const parsed = skillInput.safeParse(await request.json().catch(() => null))
    if (!parsed.success) return reply({ error: "invalid_skill_request" }, 400)
    const input = parsed.data
    const file = input.action === "get" ? input.file?.replace(/^\.\//, "") : undefined
    if (file !== undefined && skillFilePathProblem(file)) {
      return reply({ error: "invalid_skill_file_path" }, 400)
    }

    const { organizationId } = actor
    const member = await deps.resolveMember(actor)
    if (!member || member.orgMembershipId !== actor.memberId || member.userId !== actor.userId) {
      return reply({ error: "skill_access_denied" }, 403)
    }
    const skills = [...deps.builtinSkills(), ...await deps.marketplaceSkills({ organizationId, member })]
      .sort((a, b) => a.name.localeCompare(b.name) || a.capability.localeCompare(b.capability))
    if (input.action === "list") {
      const { query } = input
      const bySkillId = query && isDenTypeId("configObject", query)
      const exact = skills.find((skill) => skill.capability === query)
      const matches = bySkillId
        ? skills.filter((skill) => skill.capability.startsWith("plugin:") && skill.capability.endsWith(`:${query}`))
        : exact ? [exact] : filterRemoteSkills(skills, query)
      return reply({ skills: matches.map(({ name, title, description, capability }) => ({
        name, description, capability, ...(bySkillId ? { title } : {}),
      })) })
    }

    const skill = findSkill(skills, input.name)
    if (!skill) return reply({ error: "unknown_skill", message: "Use the exact name or capability from the skill list." }, 404)
    const source = await deps.readSource({ organizationId, member, skill })
    if (!source) return reply({ error: "skill_unavailable" }, 404)
    if ("blocked" in source) {
      return reply({ error: "skill_needs_setup", message: "A required connection is not ready. Check the skill in the OpenWork Library." }, 403)
    }

    const entries = (source.files ?? []).filter(({ path, size }) => !skillFilePathProblem(path) && size <= SKILL_FILE_MAX_BYTES)
    const { name } = skill
    if (file !== undefined) {
      const entry = entries.find(({ path }) => path === file)
      if (!entry) return reply({ error: "unknown_skill_file" }, 404)
      const bytes = await deps.readFile(organizationId, entry)
      if (!bytes) return reply({ error: "skill_unavailable" }, 404)
      return reply({ name, content: skillFileText(bytes) ?? "This supporting file is binary and cannot be displayed as text." })
    }

    const files = entries.map(({ path, size }) => ({ path, size }))
    return reply({ name, content: standardSkillMarkdown(skill, source.content), ...(files.length ? { files } : {}) })
  }
}

export async function cloudChatSkills(actor: CloudActor, request: Request): Promise<Response> {
  const [{ resolveMcpMemberIdentity }, builtin, marketplace, { readSkillFileBytes }, { withPrimaryReads }, { artifactStorageSupported }] = await Promise.all([
    import("../mcp/external-capabilities.js"),
    import("../mcp/builtin-skills.js"),
    import("../mcp/marketplace-capabilities.js"),
    import("../skill-file-blobs.js"),
    import("../read-routing.js"),
    import("../mcp-app-storage/index.js"),
  ])
  const handler = createCloudChatSkills({
    resolveMember: resolveMcpMemberIdentity,
    builtinSkills: builtin.listBuiltinSkillDescriptors,
    marketplaceSkills: marketplace.listAccessibleMarketplaceSkillDescriptors,
    readSource: async ({ organizationId, member, skill }) => {
      if (skill.capability.startsWith("skill:")) {
        const result = await builtin.executeBuiltinSkillCapability(skill.capability, organizationId, { storage: artifactStorageSupported })
        return result ? { content: result.content } : null
      }
      const sources = await marketplace.listAccessibleMarketplaceSkillSources({ organizationId, member })
      return sources.get(skill.capability) ?? null
    },
    readFile: readSkillFileBytes,
  })
  return withPrimaryReads(() => handler(actor, request))
}
