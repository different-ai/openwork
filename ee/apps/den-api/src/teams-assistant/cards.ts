const cardTextLimit = 2_000
const answerTextLimit = 4_000
const turnIdLimit = 256

type ActionKind = "stop" | "approve" | "deny"

function visibleText(text: string, limit: number, fallback: string): string {
  const prefix = text.length > limit ? text.slice(0, limit - 1).replace(/[\uD800-\uDBFF]$/, "") : text
  const safe = prefix.replace(/<(?=\s*\/?\s*at(?=[\s/>]|$))/gi, "‹").trim()
  return safe ? safe + (text.length > limit ? "…" : "") : fallback
}

function cardActivity(
  text: string,
  turnId: string,
  fallback: string,
  actions: ReadonlyArray<{ kind: ActionKind; title: string }>,
): Record<string, unknown> {
  const label = visibleText(text, cardTextLimit, fallback)
  const message = { type: "message", text: label, textFormat: "plain" }
  if (turnId.length > turnIdLimit || !turnId.trim()) return message

  return {
    ...message,
    attachments: [{
      contentType: "application/vnd.microsoft.card.adaptive",
      content: {
        $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
        type: "AdaptiveCard",
        version: "1.2",
        body: [{ type: "TextBlock", text: label, wrap: true }],
        actions: actions.map(({ kind, title }) => ({
          type: "Action.Submit",
          title,
          data: { kind, turnId },
        })),
      },
    }],
  }
}

export function progressActivity(text: string, turnId: string): Record<string, unknown> {
  return cardActivity(text, turnId, "Working on it…", [{ kind: "stop", title: "Stop" }])
}

export function answerActivity(text: string): Record<string, unknown> {
  return { type: "message", text: visibleText(text, answerTextLimit, "No answer available."), textFormat: "plain" }
}

export function approvalActivity(text: string, turnId: string): Record<string, unknown> {
  return cardActivity(text, turnId, "Approval required.", [
    { kind: "approve", title: "Approve" },
    { kind: "deny", title: "Deny" },
  ])
}
