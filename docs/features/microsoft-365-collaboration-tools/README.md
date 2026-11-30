# Microsoft 365 collaboration tools

`microsoft365CollaborationTools` is off by default in cloud and self-hosted deployments. Owner: `benjaminshafii`.

## What changes

Adds ten Microsoft 365 capabilities covering Teams channel conversations, Teams chat membership, SharePoint modern pages, Outlook free/busy availability, and Outlook draft editing:

| Tool | Route | Permission required |
| --- | --- | --- |
| `listMicrosoft365TeamsChatMembers` | `GET /v1/capabilities/microsoft-365/teams-chats/:chatId/members` | Existing `teamsChatRead` or `teamsChatSend` (`Chat.Read`) |
| `listMicrosoft365ChannelMessages` | `GET /v1/capabilities/microsoft-365/teams/:teamId/channels/:channelId/messages` | New opt-in `teamsChannelRead` (`Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Read.All`) |
| `listMicrosoft365ChannelMessageReplies` | `GET /v1/capabilities/microsoft-365/teams/:teamId/channels/:channelId/messages/:messageId/replies` | New opt-in `teamsChannelRead` |
| `postMicrosoft365ChannelMessage` | `POST /v1/capabilities/microsoft-365/teams/:teamId/channels/:channelId/messages` | New opt-in `teamsChannelSend` (`Team.ReadBasic.All`, `Channel.ReadBasic.All`, `ChannelMessage.Send`), requires `confirmSend: true` |
| `replyMicrosoft365ChannelMessage` | `POST /v1/capabilities/microsoft-365/teams/:teamId/channels/:channelId/messages/:messageId/replies` | New opt-in `teamsChannelSend`, requires `confirmSend: true` |
| `listMicrosoft365SitePages` | `GET /v1/capabilities/microsoft-365/sites/:siteId/pages` | Existing `sitesRead` (`Sites.Read.All`) |
| `readMicrosoft365SitePage` | `GET /v1/capabilities/microsoft-365/sites/:siteId/pages/:pageId` | Existing `sitesRead` |
| `resolveMicrosoft365SitePageLink` | `GET /v1/capabilities/microsoft-365/site-page-by-link` | Existing `sitesRead` |
| `getMicrosoft365CalendarAvailability` | `POST /v1/capabilities/microsoft-365/calendar-availability` | Existing `calendarRead` (`Calendars.Read`) |
| `updateMicrosoft365MailDraft` | `PATCH /v1/capabilities/microsoft-365/mail-drafts/:messageId` | Existing `mailDraft` (`Mail.ReadWrite`), verifies `isDraft === true` before patching |

## How to try it

1. Turn on `microsoft365CollaborationTools` for a test organization in `/admin`.
2. In **Manage › Connectors › Microsoft 365 › Settings**, optionally enable **Read Teams channel messages** and/or **Send Teams channel messages** (and grant admin consent in Entra if required), then reconnect the test member's Microsoft account.
3. Ask the agent to:
   - List members of an existing Teams chat, read posts/replies in a Teams channel, or post a confirmed channel message.
   - List SharePoint pages on a site, read a page, or resolve a `SitePages/*.aspx` URL.
   - Check free/busy availability for colleagues over a time window.
   - Edit an existing unsent Outlook draft's subject, body, or recipients.

## Turning it off (kill switch)

Safe to turn off at any moment without a deploy:

- All ten routes immediately return `404 { error: "feature_disabled", feature: "microsoft365CollaborationTools" }`.
- Both MCP catalogs (`search_capabilities` and legacy `/mcp` `tools/list`) hide all ten tools.
- The two new Teams channel checkboxes are hidden in Den connector settings unless already selected (so an admin can still clear them).
- No database tables or persisted state depend on this flag.

## What to watch

- `409 needs_connection` when a permission toggle is disabled on the connector or the member has not reconnected after enabling new channel scopes.
- `400 invalid_request` when `updateMicrosoft365MailDraft` is called with a non-draft message ID, or `resolveMicrosoft365SitePageLink` is given a non-`SitePages/*.aspx` URL.
- `502 microsoft_graph_error` for upstream Graph errors (such as missing Entra admin consent on `ChannelMessage.Read.All` or `Sites.Read.All`).
