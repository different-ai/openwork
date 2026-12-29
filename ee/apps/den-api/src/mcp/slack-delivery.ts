export const SLACK_DELIVERY_GUIDANCE = [
  "Before saying a Slack send is impossible, check the allowed tools for this account and workspace. Search separately for slack_send_message and slack_send_message_draft if needed.",
  "Use slack_send_as_bot with target me for a self-notification. To message a teammate as the member, resolve the recipient in Slack and use slack_send_message with their user ID as channel_id.",
  "If a route is blocked, explain why and name any permitted alternative in the first answer. Respect bot-only instructions and ask before changing sender, destination or routine settings. A draft or fallback DM does not deliver a channel post.",
  "Verify the destination and message receipt before claiming delivery. A manual post does not verify a scheduled run. Check for an existing post before retrying an uncertain send.",
].join(" ")

export const SLACK_UPLOAD_GUIDANCE = "If files:write is missing, check which layer needs action. The Slack app admin checks User Token Scopes, the OpenWork admin checks Requested OAuth scopes while preserving existing permissions, then the member consents and verifies the grant. Say which checks are unknown. Do not loop sign-in, broaden access or retry an uncertain upload."

export function slackDeliveryHint(tool: string, tools: readonly string[]): string {
  switch (tool) {
    case "slack_send_as_bot": {
      const member = tools.includes("slack_send_message")
        ? "Check slack_send_message for an authorized send as the member."
        : tools.includes("slack_send_message_draft")
          ? "The listed member alternative is a draft only. Check for permission to send separately."
          : "Check the member connection and search for slack_send_message before ruling out a member send."
      return `Use target me for self-notifications. ${member} Ask before changing sender. Keep bot-only instructions in force.`
    }
    case "slack_send_message":
      return "Posts as the member. In Automations, write compact Markdown tables with outer pipes and no code fences. OpenWork aligns them in a single post. Confirm the intended sender and recipient and verify the message receipt. For self-notifications look for slack_send_as_bot."
    case "slack_send_message_draft":
      return "Draft only. Tell the member that nothing was sent."
    case "slack_upload_files":
      return SLACK_UPLOAD_GUIDANCE
    default:
      return ""
  }
}
