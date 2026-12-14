import { z } from "zod"

export const teamsRichMessageSchema = z.strictObject({
  content: z.string().max(20_000).regex(/\S/, "Message content must not be blank"),
  mentions: z.array(z.strictObject({
    userId: z.guid(),
    displayName: z.string().max(256).trim().min(1),
  })).max(20).optional(),
  heading: z.string().max(256).trim().min(1).optional(),
  links: z.array(z.strictObject({
    label: z.string().max(256).trim().min(1),
    url: z.url().max(2_048).regex(/^https:\/\/[^/?#\s\\][^\s\\]*$/i, "Expected an HTTPS URL"),
  })).max(10).optional(),
})

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;")
}

function renderLines(value: string): string {
  return escapeHtml(value).replace(/\r\n|\r|\n/g, "<br>")
}

export function renderTeamsRichMessage(input: z.input<typeof teamsRichMessageSchema>): Record<string, unknown> {
  const { content, heading, links = [], mentions = [] } = teamsRichMessageSchema.parse(input)
  const blocks: string[] = []
  if (mentions.length > 0) {
    blocks.push(mentions.map(({ displayName }, id) => `<at id="${id}">${escapeHtml(displayName)}</at>`).join(" "))
  }
  if (heading) blocks.push(`<h3>${renderLines(heading)}</h3>`)
  blocks.push(renderLines(content))
  for (const { label, url } of links) {
    blocks.push(`<a href="${escapeHtml(url)}">${renderLines(label)}</a>`)
  }

  return {
    body: { contentType: "html", content: blocks.join("<br>") },
    ...(mentions.length > 0 ? {
      mentions: mentions.map(({ userId, displayName }, id) => ({
        id,
        mentionText: displayName,
        mentioned: { user: { id: userId, displayName, userIdentityType: "aadUser" } },
      })),
    } : {}),
  }
}
