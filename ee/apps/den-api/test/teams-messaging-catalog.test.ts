import assert from "node:assert/strict"
import { test } from "node:test"
import { filterTeamsMessaging } from "../src/mcp/catalog-availability.js"

const entry = (operationId: string) => ({ operation: { operationId } })

test("Teams messaging only offers the seven new tools on opt-in and preserves existing tools on rollback", () => {
  const existing = ["listMicrosoft365ChannelMessages", "postMicrosoft365ChannelMessage", "listMicrosoft365TeamsChatMembers"].map(entry)
  const catalog = [...existing, ...[
    "getMicrosoft365TeamsChatMessage",
    "getMicrosoft365TeamsChannelMessage",
    "getMicrosoft365TeamsChannelReply",
    "searchMicrosoft365TeamsMessages",
    "sendMicrosoft365TeamsRichChatMessage",
    "postMicrosoft365TeamsRichChannelMessage",
    "replyMicrosoft365TeamsRichChannelMessage",
  ].map(entry)]
  assert.deepEqual(filterTeamsMessaging(catalog), existing)
  assert.equal(filterTeamsMessaging(catalog, true), catalog)
  assert.deepEqual(filterTeamsMessaging(catalog, false), existing)
})
