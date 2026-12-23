import { z } from "zod"

const nullableString = z.string().nullable()

export const teamsMessageDetailSchema = z.object({
  id: z.string(),
  chatId: nullableString,
  teamId: nullableString,
  channelId: nullableString,
  replyToId: nullableString,
  webUrl: nullableString,
  subject: nullableString,
  content: nullableString,
  contentType: nullableString,
  createdDateTime: nullableString,
  lastModifiedDateTime: nullableString,
  deletedDateTime: nullableString,
  messageType: nullableString,
  fromDisplayName: nullableString,
  fromUserId: nullableString,
  mentions: z.array(z.object({
    id: z.number().int().nullable(),
    mentionText: nullableString,
    userId: nullableString,
    conversationId: nullableString,
    applicationId: nullableString,
    tagId: nullableString,
  })),
  reactions: z.array(z.object({
    reactionType: nullableString,
    displayName: nullableString,
    createdDateTime: nullableString,
    userId: nullableString,
    userDisplayName: nullableString,
  })),
  attachments: z.array(z.object({
    id: nullableString,
    name: nullableString,
    contentType: nullableString,
    teamsAppId: nullableString,
  })),
})

export type TeamsMessageDetail = z.infer<typeof teamsMessageDetailSchema>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function readRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {}
}

function readString(value: unknown): string | null {
  return typeof value === "string" ? value : null
}

function readRecords(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isRecord) : []
}

export function extractTeamsMessageDetail(json: unknown): TeamsMessageDetail {
  const root = readRecord(json)
  const message = isRecord(root.resource) ? root.resource : root
  const body = readRecord(message.body)
  const channelIdentity = readRecord(message.channelIdentity)
  const from = readRecord(message.from)
  const fromUser = readRecord(from.user)
  const fromApplication = readRecord(from.application)

  return {
    id: readString(message.id) ?? "",
    chatId: readString(message.chatId),
    teamId: readString(channelIdentity.teamId),
    channelId: readString(channelIdentity.channelId),
    replyToId: readString(message.replyToId),
    webUrl: readString(message.webUrl) ?? readString(message.webLink),
    subject: readString(message.subject),
    content: readString(body.content),
    contentType: readString(body.contentType),
    createdDateTime: readString(message.createdDateTime),
    lastModifiedDateTime: readString(message.lastModifiedDateTime),
    deletedDateTime: readString(message.deletedDateTime),
    messageType: readString(message.messageType),
    fromDisplayName: readString(fromUser.displayName) ?? readString(fromApplication.displayName),
    fromUserId: readString(fromUser.id),
    mentions: readRecords(message.mentions).map((mention) => {
      const mentioned = readRecord(mention.mentioned)
      return {
        id: typeof mention.id === "number" && Number.isSafeInteger(mention.id) ? mention.id : null,
        mentionText: readString(mention.mentionText),
        userId: readString(readRecord(mentioned.user).id),
        conversationId: readString(readRecord(mentioned.conversation).id),
        applicationId: readString(readRecord(mentioned.application).id),
        tagId: readString(readRecord(mentioned.tag).id),
      }
    }),
    reactions: readRecords(message.reactions).map((reaction) => {
      const user = readRecord(readRecord(reaction.user).user)
      return {
        reactionType: readString(reaction.reactionType),
        displayName: readString(reaction.displayName),
        createdDateTime: readString(reaction.createdDateTime),
        userId: readString(user.id),
        userDisplayName: readString(user.displayName),
      }
    }),
    attachments: readRecords(message.attachments).map((attachment) => ({
      id: readString(attachment.id),
      name: readString(attachment.name),
      contentType: readString(attachment.contentType),
      teamsAppId: readString(attachment.teamsAppId),
    })),
  }
}
