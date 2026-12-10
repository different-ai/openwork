import type { CallToolResult, McpServer } from "@modelcontextprotocol/server"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { z } from "zod"
import { latestConfigObjectVersions } from "../../config-object-versions.js"
import { withPrimaryReads } from "../../read-routing.js"
import { readSkillFileBytes } from "../../skill-file-blobs.js"
import { SKILL_FILE_MAX_BYTES, SKILL_FILES_MAX_COUNT, skillFileMimeType, skillFilePathProblem, skillFilesFromPayload, skillFileText } from "../../skill-files.js"
import { listAccessibleMarketplaceCapabilityReferencesFor, listAccessibleMarketplaceSkillDescriptors, parseMarketplaceCapabilityName } from "../marketplace-capabilities.js"
import { GET_SKILL_TOOL_NAME, LIST_SKILLS_TOOL_NAME, SKILL_TOOL_ANNOTATIONS } from "../skill-tools.js"
import type { LibraryToolContext } from "./context.js"

const defaultLimit = 50
const maxLimit = 100
const maxTextLength = 200_000
const textLimitNote = `Text is limited to ${maxTextLength.toLocaleString("en-US")} characters.`
const truncationNote = "Text was truncated."
const skillName = z.string().min(1).max(64).describe("The exact skill name from the workspace skill catalog.")
const filePath = z.string().min(1).max(255)
const textContent = z.string().max(maxTextLength)
const skillSummary = z.strictObject({
  name: z.string().max(64),
  title: z.string().max(255),
  description: z.string().max(1_024),
})
const supportingFile = z.strictObject({
  path: filePath,
  size: z.number().int().nonnegative().describe("Size in bytes."),
})
const listOutput = z.strictObject({
  skills: z.array(skillSummary).max(maxLimit),
  total: z.number().int().nonnegative().describe("Number of matches before applying the limit."),
  truncated: z.boolean(),
})
const skillOutput = skillSummary.extend({
  content: textContent,
  files: z.array(supportingFile).max(SKILL_FILES_MAX_COUNT),
  truncated: z.boolean(),
})
const fileOutput = z.strictObject({
  name: skillSummary.shape.name,
  file: supportingFile.extend({ mimeType: z.string(), binary: z.boolean() }),
  content: textContent.optional(),
  truncated: z.boolean(),
})

function unavailable(message: string): CallToolResult {
  return { isError: true, content: [{ type: "text", text: message }] }
}

function boundedText(content: string): { content: string; truncated: boolean } {
  if (content.length <= maxTextLength) return { content, truncated: false }
  const last = content.charCodeAt(maxTextLength - 1)
  const end = last >= 0xd800 && last <= 0xdbff ? maxTextLength - 1 : maxTextLength
  return { content: content.slice(0, end), truncated: true }
}

async function readSkill(context: LibraryToolContext, name: string) {
  return withPrimaryReads(async () => {
    const { organizationId, member } = context
    const [skill, duplicate] = (await listAccessibleMarketplaceSkillDescriptors({ organizationId, member }))
      .filter((entry) => entry.name === name)
    if (!skill || duplicate) return null
    const ids = parseMarketplaceCapabilityName(skill.capability)
    if (!ids) return null
    const references = await listAccessibleMarketplaceCapabilityReferencesFor({ organizationId, member, configObjectId: ids.configObjectId })
    if (!references.some((reference) => reference.pluginId === ids.pluginId && reference.objectType === "skill")) return null

    const id = normalizeDenTypeId("configObject", ids.configObjectId)
    const version = (await latestConfigObjectVersions([id], organizationId)).get(id)
    if (version?.rawSourceText == null || version.isDeletedVersion) return null
    const files = skillFilesFromPayload(version.normalizedPayloadJson)
    if (files.length > SKILL_FILES_MAX_COUNT) return null
    return { skill, markdown: version.rawSourceText, files }
  })
}

function summarizeSkill({ name, title, description }: z.infer<typeof skillSummary>): z.infer<typeof skillSummary> {
  return { name, title, description }
}

export function registerLibrarySkillTools(server: McpServer, context: LibraryToolContext): void {
  server.registerTool(LIST_SKILLS_TOOL_NAME, {
    title: "List skills",
    description: "Returns the names, titles, and descriptions of skills available to the signed-in member in their OpenWork workspace.",
    inputSchema: z.strictObject({
      query: z.string().trim().max(200).optional().describe("Case-insensitive text matched against skill names, titles, and descriptions."),
      limit: z.number().int().min(1).max(maxLimit).default(defaultLimit).describe("Maximum number of results. Defaults to 50 and accepts up to 100."),
    }),
    outputSchema: listOutput,
    annotations: SKILL_TOOL_ANNOTATIONS,
  }, async ({ query, limit }): Promise<CallToolResult> => {
    const catalog = await withPrimaryReads(() => listAccessibleMarketplaceSkillDescriptors(context))
    const matchText = query?.toLowerCase()
    const matches = matchText
      ? catalog.filter(({ name, title, description }) => [name, title, description].some((field) => field.toLowerCase().includes(matchText)))
      : catalog
    const skills = matches.slice(0, limit).map(summarizeSkill)
    const payload: z.infer<typeof listOutput> = { skills, total: matches.length, truncated: skills.length < matches.length }
    return { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload }
  })

  server.registerTool(GET_SKILL_TOOL_NAME, {
    title: "Read skill document",
    description: `Returns the saved Markdown of an available OpenWork skill and the paths and sizes of its supporting files. ${textLimitNote}`,
    inputSchema: z.strictObject({ name: skillName }),
    outputSchema: skillOutput,
    annotations: SKILL_TOOL_ANNOTATIONS,
  }, async ({ name }): Promise<CallToolResult> => {
    const source = await readSkill(context, name)
    if (!source) return unavailable("This skill is not available to you.")
    const files = source.files.map(({ path, size }) => ({ path, size }))
    const payload: z.infer<typeof skillOutput> = { ...summarizeSkill(source.skill), ...boundedText(source.markdown), files }
    const parts = [payload.content]
    if (payload.truncated) parts.push(truncationNote)
    if (files.length) parts.push(`Supporting files:\n${files.map(({ path, size }) => `- ${path} (${size} bytes)`).join("\n")}`)
    return { content: [{ type: "text", text: parts.join("\n\n") }], structuredContent: payload }
  })

  server.registerTool("get_skill_file", {
    title: "Read skill file",
    description: `Returns the UTF-8 text and metadata of one supporting file from an available OpenWork skill. Non-text files return metadata only. ${textLimitNote}`,
    inputSchema: z.strictObject({
      name: skillName,
      file: filePath.describe("The exact path in the skill document's supporting file list, relative to the skill folder."),
    }),
    outputSchema: fileOutput,
    annotations: SKILL_TOOL_ANNOTATIONS,
  }, async ({ name, file }): Promise<CallToolResult> => {
    const message = "This supporting file is not available to you."
    if (skillFilePathProblem(file)) return unavailable(message)
    const source = await readSkill(context, name)
    const entry = source?.files.find(({ path }) => path === file)
    if (!entry || entry.size > SKILL_FILE_MAX_BYTES) return unavailable(message)
    const bytes = await readSkillFileBytes(context.organizationId, entry)
    if (!bytes) return unavailable(message)

    const text = skillFileText(bytes)
    const mimeType = skillFileMimeType(entry.path, text !== null)
    const metadata = {
      path: entry.path,
      size: entry.size,
      mimeType: typeof mimeType === "string" ? mimeType : text === null ? "application/octet-stream" : "text/plain",
      binary: text === null,
    }
    if (text === null) {
      const payload: z.infer<typeof fileOutput> = { name, file: metadata, truncated: false }
      const note = `This supporting file is not text (${metadata.mimeType}, ${entry.size} bytes).`
      return { content: [{ type: "text", text: note }], structuredContent: payload }
    }
    const payload = { name, file: metadata, ...boundedText(text) } satisfies z.infer<typeof fileOutput>
    const fallback = payload.truncated ? `${payload.content}\n\n${truncationNote}` : payload.content
    return { content: [{ type: "text", text: fallback }], structuredContent: payload }
  })
}
