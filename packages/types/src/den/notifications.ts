import { z } from "zod"

/** Where a notification can go. The inbox in the app always gets a copy; these are the extra places. */
export const NOTIFICATION_DESTINATIONS = ["desktop", "slack", "email"] as const
export type NotificationDestination = (typeof NOTIFICATION_DESTINATIONS)[number]

export const NOTIFICATION_LEVELS = ["interrupt", "inbox"] as const
export type NotificationLevel = (typeof NOTIFICATION_LEVELS)[number]

export const NOTIFICATION_TITLE_MAX = 120
export const NOTIFICATION_MESSAGE_MAX = 2_000
export const NOTIFICATION_LINK_MAX = 2_000
export const NOTIFICATION_KEY_MAX = 128

export const notificationDestinationSchema = z.enum(NOTIFICATION_DESTINATIONS).meta({ ref: "NotificationDestination" })
export const notificationLevelSchema = z.enum(NOTIFICATION_LEVELS).meta({ ref: "NotificationLevel" })

export const sendNotificationSchema = z.strictObject({
  message: z.string().trim().min(1).max(NOTIFICATION_MESSAGE_MAX)
    .describe("What the person needs to know, in plain words. Say what happened and what, if anything, they should do."),
  title: z.string().trim().min(1).max(NOTIFICATION_TITLE_MAX).optional()
    .describe("A short headline. Defaults to the first line of the message."),
  link: z.url({ protocol: /^https$/ }).max(NOTIFICATION_LINK_MAX).optional()
    .describe("An https link to where the person acts or reads more."),
  level: notificationLevelSchema.default("inbox")
    .describe("interrupt: a banner, Slack DM or email now, for something the person must act on or would want to know at once. inbox: kept in the app's notification list only. Most messages are inbox; saying nothing at all is often best."),
  via: z.union([z.literal("auto"), z.array(notificationDestinationSchema).min(1).max(NOTIFICATION_DESTINATIONS.length)]).default("auto")
    .describe("auto lets OpenWork choose. Name destinations only when the person asked for them, such as \"notify me on Slack\": they are then used right away, whatever the level."),
  key: z.string().trim().min(1).max(NOTIFICATION_KEY_MAX).optional()
    .describe("A stable name for this message, such as build:main. A second message with the same key within a day is not delivered again."),
}).meta({ ref: "SendNotificationRequest" })
export type SendNotificationInput = z.input<typeof sendNotificationSchema>

export const NOTIFY_MEMBERS_MAX_NAMED = 100
export const NOTIFY_MEMBERS_MAX_RECIPIENTS = 500
export const notifyMembersSchema = z.strictObject({
  ...sendNotificationSchema.shape,
  to: z.union([z.literal("everyone"), z.array(z.string().trim().min(1).max(320)).min(1).max(NOTIFY_MEMBERS_MAX_NAMED)])
    .describe("everyone: every member of the organization, the sender included. Or a list of member ids or email addresses."),
}).meta({ ref: "NotifyMembersRequest" })
export type NotifyMembersInput = z.input<typeof notifyMembersSchema>

export const notificationDeliveryStatusSchema = z.enum(["sent", "queued", "skipped"])
export const notificationDeliverySchema = z.object({
  destination: notificationDestinationSchema,
  status: notificationDeliveryStatusSchema,
  reason: z.string().max(64).nullable()
    .describe("Why it was queued or skipped: desktop_offline, slack_app_not_installed, member_not_linked, slack_error, email_unavailable, interrupt_budget."),
}).meta({ ref: "NotificationDelivery" })
export type NotificationDelivery = z.infer<typeof notificationDeliverySchema>

export const notificationSourceSchema = z.enum(["tool", "api"]).describe("tool: a chat, Automation or agent through OpenWork Connect. api: the CLI or API.")

export const notificationSchema = z.object({
  id: z.string(),
  title: z.string(),
  message: z.string(),
  link: z.string().nullable(),
  level: notificationLevelSchema,
  source: notificationSourceSchema,
  deliveries: z.array(notificationDeliverySchema),
  createdAt: z.iso.datetime(),
}).meta({ ref: "Notification" })
export type Notification = z.infer<typeof notificationSchema>

export const sendNotificationResponseSchema = z.object({
  result: z.enum(["delivered", "duplicate"]).describe("duplicate: the same message or key went to this person in the last day, so nothing was sent again."),
  notification: notificationSchema,
}).meta({ ref: "SendNotificationResponse" })
export type SendNotificationResponse = z.infer<typeof sendNotificationResponseSchema>

export const notifyMemberResultSchema = z.object({
  memberId: z.string(),
  email: z.string().nullable(),
  name: z.string().nullable(),
  result: z.enum(["delivered", "duplicate", "rate_limited", "failed"])
    .describe("failed: this person's notification could not be stored or sent; the others were not affected."),
  deliveries: z.array(notificationDeliverySchema),
}).meta({ ref: "NotifyMemberResult" })

export const notifyMembersResponseSchema = z.object({
  recipients: z.number().int(),
  delivered: z.number().int(),
  duplicate: z.number().int(),
  rateLimited: z.number().int(),
  failed: z.number().int(),
  results: z.array(notifyMemberResultSchema),
}).meta({ ref: "NotifyMembersResponse" })
export type NotifyMembersResponse = z.infer<typeof notifyMembersResponseSchema>

export const notificationListSchema = z.object({
  notifications: z.array(notificationSchema),
  nextCursor: z.string().nullable().optional().describe("Pass as cursor to fetch the next page; null on the last page."),
}).meta({ ref: "NotificationList" })
export type NotificationList = z.infer<typeof notificationListSchema>

export const claimNotificationResponseSchema = z.object({
  claimed: z.boolean().describe("True for the first desktop to claim it; that desktop shows the banner and no other does."),
}).meta({ ref: "ClaimNotificationResponse" })
