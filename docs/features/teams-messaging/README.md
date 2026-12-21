# Microsoft Teams messaging

- Feature: `teamsMessaging`
- Deployments: cloud and self-hosted; default **off** on both
- Owner: `benjaminshafii`

## What changes

Members can search Teams messages, read individual messages or channel replies,
and send formatted messages through the native Microsoft 365 MCP capabilities.
The feature uses the member's connected Microsoft 365 account and existing
Teams delegated grants. Microsoft Graph still enforces the member's access to
Teams conversations. There are no new OAuth scopes, app-only permissions, or bot
identity; messages are sent as the connected member.

| Operation | What it does | Required delegated grant |
| --- | --- | --- |
| `getMicrosoft365TeamsChatMessage` | Read a message by chat and message ID. | Teams chat read |
| `getMicrosoft365TeamsChannelMessage` | Read a channel message by team, channel, and message ID. | Teams channel read |
| `getMicrosoft365TeamsChannelReply` | Read a reply by team, channel, parent message, and reply ID. | Teams channel read |
| `searchMicrosoft365TeamsMessages` | Search Teams messages visible to the member using `query`, with `from` and `size` for paging. | Both Teams chat and channel read |
| `sendMicrosoft365TeamsRichChatMessage` | Send to an existing chat. | Teams chat send |
| `postMicrosoft365TeamsRichChannelMessage` | Start a thread in an existing channel. | Teams channel send |
| `replyMicrosoft365TeamsRichChannelMessage` | Reply to an existing channel message. | Teams channel send |

The three rich writes require an explicit request to send the specific message
to the specific destination. Set `confirmSend: true` only after that approval.
The request includes a `message` object with `content` and optional `heading`,
`links` (`{ label, url }` entries), and `mentions` (`{ userId, displayName }`
entries). For example, after approval:

```json
{
  "confirmSend": true,
  "message": {
    "heading": "Weekly review",
    "content": "The notes are ready.",
    "links": [{ "label": "Review notes", "url": "https://example.com/notes" }]
  }
}
```

## Try, roll out, and turn off

1. Enable `teamsMessaging` for an internal test organization or active member in
   `/admin`, or use the self-hosted operator configuration. Connect a Microsoft
   365 test account with the grants needed for the operations under test.
2. In a test tenant, search for a known message and read a chat message, a channel
   message, and a channel reply by ID. Verify a member with only one of the two
   read grants cannot use search.
3. Test that a missing or false `confirmSend` is rejected without posting. For
   each write, use a dedicated test destination and obtain explicit approval;
   verify the message, formatting, links, and mentions in Teams, and check that
   the sender is the connected member. If a write times out or has an uncertain
   result, check Teams before retrying to avoid duplicate messages.
4. Before broadening the rollout, review feature usage in `/admin` and watch for
   validation errors, permission or policy denials, and Microsoft Graph errors
   or throttling. Roll out organization by organization before turning it on
   for everyone.

Turning the feature off (or using the deployment kill switch) blocks new
requests to these seven operations before they reach Graph. Existing Teams
capabilities are unchanged. Turning it off does not revoke the Microsoft 365
connection or delete, edit, or recall anything already sent in Teams. Requests
that passed the gate before it was turned off may still complete.
