import assert from "node:assert/strict"
import { after, test } from "node:test"
import { normalizeDenTypeId } from "@openwork-ee/utils/typeid"
import { bootDen, field, list, startFakeHttpServer, summary } from "./harness.js"

const base = "/v1/capabilities/microsoft-365"
const teamId = "sample-team-1"
const channelId = "19:sample-channel@thread.tacv2"
const messageId = "1700000000000"
const chatId = "19:sample-chat@thread.v2"
const siteId = "contoso.sharepoint.com,site-1,web-1"
const pageId = "sample-page-1"
const draftId = "sample-draft-1"

const flagCases = [
  { method: "GET" as const, route: `/teams-chats/${encodeURIComponent(chatId)}/members`, name: "listMicrosoft365TeamsChatMembers", action: "capability.teams.chat_member.list", feature: "teamsChatRead", scopes: ["Chat.Read"] },
  { method: "GET" as const, route: `/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages`, name: "listMicrosoft365ChannelMessages", action: "capability.teams.channel_message.list", feature: "teamsChannelRead", scopes: ["Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All"] },
  { method: "GET" as const, route: `/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages/${messageId}/replies`, name: "listMicrosoft365ChannelMessageReplies", action: "capability.teams.channel_reply.list", feature: "teamsChannelRead", scopes: ["Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All"] },
  { method: "POST" as const, route: `/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages`, name: "postMicrosoft365ChannelMessage", action: "capability.teams.channel_message.send", feature: "teamsChannelSend", scopes: ["Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Send"], body: { subject: "Weekly sync", content: "Hello channel", confirmSend: true } },
  { method: "POST" as const, route: `/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages/${messageId}/replies`, name: "replyMicrosoft365ChannelMessage", action: "capability.teams.channel_reply.send", feature: "teamsChannelSend", scopes: ["Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Send"], body: { content: "Thread reply", confirmSend: true } },
  { method: "GET" as const, route: `/sites/${siteId}/pages`, name: "listMicrosoft365SitePages", action: "capability.sharepoint.page.list", feature: "sitesRead", scopes: ["Sites.Read.All"] },
  { method: "GET" as const, route: `/sites/${siteId}/pages/${pageId}`, name: "readMicrosoft365SitePage", action: "capability.sharepoint.page.read", feature: "sitesRead", scopes: ["Sites.Read.All"] },
  { method: "GET" as const, route: `/site-page-by-link?url=${encodeURIComponent("https://contoso.sharepoint.com/sites/Engineering/SitePages/Guide.aspx")}`, name: "resolveMicrosoft365SitePageLink", action: "capability.sharepoint.page.resolve", feature: "sitesRead", scopes: ["Sites.Read.All"] },
  { method: "POST" as const, route: "/calendar-availability", name: "getMicrosoft365CalendarAvailability", action: "capability.outlook_calendar.availability.read", feature: "calendarRead", scopes: ["Calendars.Read"], body: { schedules: ["alex@example.com"], start: "2026-11-27T09:00:00Z", end: "2026-11-27T17:00:00Z", timeZone: "Europe/London", intervalMinutes: 30 } },
  { method: "PATCH" as const, route: `/mail-drafts/${draftId}`, name: "updateMicrosoft365MailDraft", action: "capability.outlook_mail.draft.update", feature: "mailDraft", scopes: ["Mail.ReadWrite"], body: { subject: "Updated draft subject", body: "Updated body" } },
]

const graphCalls: Array<{ method: string; path: string; prefer?: string }> = []
const graph = await startFakeHttpServer((request, bodyText, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host}`)
  graphCalls.push({ method: request.method ?? "GET", path: url.pathname, prefer: request.headers.prefer as string | undefined })
  const reply = (status: number, payload: object) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(payload))

  if (request.method === "GET" && url.pathname === "/v1.0/me/messages") {
    return reply(200, { value: [{ id: "legacy-mail", subject: "Existing mail still works" }] })
  }

  // Teams chat members
  if (request.method === "GET" && url.pathname === `/v1.0/chats/${encodeURIComponent(chatId)}/members`) {
    if (url.searchParams.get("$skiptoken") === "page2") {
      return reply(200, { value: [{ id: "mem-2", displayName: "Morgan Example", email: "morgan@example.com", userId: "u2", roles: [] }] })
    }
    url.searchParams.set("$skiptoken", "page2")
    return reply(200, {
      value: [{ id: "mem-1", displayName: "Alex Example", email: "alex@example.com", userId: "u1", roles: ["owner"] }],
      "@odata.nextLink": url.href,
    })
  }

  // Teams channel messages (GET + POST)
  const channelMessagesPath = `/v1.0/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages`
  if (request.method === "GET" && url.pathname === channelMessagesPath) {
    return reply(200, {
      value: [{
        id: messageId,
        createdDateTime: "2026-11-28T10:00:00Z",
        lastModifiedDateTime: "2026-11-28T10:00:00Z",
        subject: "Launch update",
        messageType: "message",
        body: { contentType: "text", content: "Ready to ship" },
        from: { user: { id: "u1", displayName: "Alex Example" } },
        webUrl: "https://teams.microsoft.com/l/message/1",
      }],
    })
  }
  if (request.method === "POST" && url.pathname === channelMessagesPath) {
    const parsed = JSON.parse(bodyText || "{}")
    return reply(201, {
      id: "new-channel-msg-1",
      createdDateTime: "2026-11-29T12:00:00Z",
      lastModifiedDateTime: "2026-11-29T12:00:00Z",
      subject: parsed.subject ?? "",
      messageType: "message",
      body: parsed.body ?? { contentType: "text", content: "" },
      from: { user: { id: "u1", displayName: "Alex Example" } },
      webUrl: "https://teams.microsoft.com/l/message/new-channel-msg-1",
    })
  }

  // Teams channel replies (GET + POST)
  const channelRepliesPath = `${channelMessagesPath}/${messageId}/replies`
  if (request.method === "GET" && url.pathname === channelRepliesPath) {
    return reply(200, {
      value: [{
        id: "reply-1",
        createdDateTime: "2026-11-28T10:15:00Z",
        lastModifiedDateTime: "2026-11-28T10:15:00Z",
        subject: "",
        messageType: "message",
        body: { contentType: "text", content: "Looks good" },
        from: { user: { id: "u2", displayName: "Morgan Example" } },
        webUrl: "https://teams.microsoft.com/l/message/reply-1",
      }],
    })
  }
  if (request.method === "POST" && url.pathname === channelRepliesPath) {
    const parsed = JSON.parse(bodyText || "{}")
    return reply(201, {
      id: "reply-2",
      createdDateTime: "2026-11-29T12:05:00Z",
      lastModifiedDateTime: "2026-11-29T12:05:00Z",
      subject: "",
      messageType: "message",
      body: parsed.body ?? { contentType: "text", content: "" },
      from: { user: { id: "u1", displayName: "Alex Example" } },
      webUrl: "https://teams.microsoft.com/l/message/reply-2",
    })
  }

  // SharePoint site lookup by path + pages list + page read
  if (request.method === "GET" && url.pathname === "/v1.0/sites/contoso.sharepoint.com:/sites/Engineering") {
    return reply(200, {
      id: siteId,
      displayName: "Engineering",
      webUrl: "https://contoso.sharepoint.com/sites/Engineering",
      description: "Engineering site",
    })
  }
  if (request.method === "GET" && url.pathname === `/v1.0/sites/${siteId}/pages/microsoft.graph.sitePage`) {
    return reply(200, {
      value: [{
        id: pageId,
        name: "Guide.aspx",
        title: "Engineering Guide",
        description: "How we deploy",
        webUrl: "https://contoso.sharepoint.com/sites/Engineering/SitePages/Guide.aspx",
        createdDateTime: "2026-11-01T09:00:00Z",
        lastModifiedDateTime: "2026-11-20T09:00:00Z",
        pageLayout: "article",
      }],
    })
  }
  if (request.method === "GET" && url.pathname === `/v1.0/sites/${siteId}/pages/${pageId}/microsoft.graph.sitePage`) {
    return reply(200, {
      id: pageId,
      name: "Guide.aspx",
      title: "Engineering Guide",
      description: "How we deploy",
      webUrl: "https://contoso.sharepoint.com/sites/Engineering/SitePages/Guide.aspx",
      createdDateTime: "2026-11-01T09:00:00Z",
      lastModifiedDateTime: "2026-11-20T09:00:00Z",
      pageLayout: "article",
      canvasLayout: {
        horizontalSections: [
          { layout: "oneColumn", columns: [{ webparts: [{ innerHtml: "<h1>Guide</h1><p>Always run checks.</p>" }] }] },
        ],
      },
    })
  }

  // Calendar free/busy getSchedule
  if (request.method === "POST" && url.pathname === "/v1.0/me/calendar/getSchedule") {
    return reply(200, {
      value: [{
        scheduleId: "alex@example.com",
        availabilityView: "0022000000000000",
        scheduleItems: [{
          status: "busy",
          isPrivate: false,
          start: { dateTime: "2026-11-27T10:00:00.0000000", timeZone: "Europe/London" },
          end: { dateTime: "2026-11-27T11:00:00.0000000", timeZone: "Europe/London" },
        }],
        workingHours: {
          daysOfWeek: ["monday", "tuesday", "wednesday", "thursday", "friday"],
          startTime: "09:00:00.0000000",
          endTime: "17:00:00.0000000",
          timeZone: { name: "GMT Standard Time" },
        },
      }],
    })
  }

  // Mail draft check & update
  if (request.method === "GET" && url.pathname === `/v1.0/me/messages/${draftId}`) {
    return reply(200, { id: draftId, isDraft: true })
  }
  if (request.method === "GET" && url.pathname === "/v1.0/me/messages/sent-msg-1") {
    return reply(200, { id: "sent-msg-1", isDraft: false })
  }
  if (request.method === "PATCH" && url.pathname === `/v1.0/me/messages/${draftId}`) {
    const parsed = JSON.parse(bodyText || "{}")
    return reply(200, {
      id: draftId,
      conversationId: "conv-1",
      subject: parsed.subject ?? "Original",
      receivedDateTime: "2026-11-29T12:00:00Z",
      bodyPreview: "Updated body",
      body: parsed.body ?? { contentType: "Text", content: "Updated body" },
      isDraft: true,
      isRead: true,
      categories: [],
      parentFolderId: "drafts",
      from: { emailAddress: { name: "Alex", address: "alex@example.com" } },
      toRecipients: parsed.toRecipients ?? [{ emailAddress: { name: "Alex", address: "alex@example.com" } }],
      ccRecipients: [],
      webLink: "https://outlook.office.com/mail/draft-1",
      hasAttachments: false,
    })
  }

  return reply(404, { error: { code: "NotFound", message: `Unhandled fake Graph route: ${request.method} ${url.pathname}` } })
})
after(() => graph.close())

const den = await bootDen({ env: { DEN_MICROSOFT_GRAPH_BASE_URL: `${graph.url}/v1.0`, DEN_AUDIT_SELF_HOSTED_ENABLED: "true" } })
after(() => den.close())

const { upsertConnectedAccount, upsertOrgOAuthClient } = await import("../../src/capability-sources/oauth-credentials.js")
const { orgId, owner } = await den.createOrg(await den.signUp("Alex Example", "alex.example@example.com"), "Synthetic Sample Org")
const api = den.as(owner, orgId)
const connection = {
  organizationId: normalizeDenTypeId("organization", orgId),
  orgMembershipId: normalizeDenTypeId("member", owner.memberId),
  providerId: "microsoft-365",
}

const allFeatures = ["mailRead", "mailDraft", "calendarRead", "sitesRead", "teamsChatRead", "teamsChannelRead", "teamsChannelSend"]
const allScopes = ["User.Read", "Mail.Read", "Mail.ReadWrite", "Calendars.Read", "Sites.Read.All", "Chat.Read", "Team.ReadBasic.All", "Channel.ReadBasic.All", "ChannelMessage.Read.All", "ChannelMessage.Send"]

async function configure(features: string[], scopes: string[]) {
  await upsertOrgOAuthClient({
    ...connection,
    clientId: "sample-collab-client",
    createdByOrgMembershipId: connection.orgMembershipId,
    extra: { features, tenantId: "b0b0cafe-3141-4bee-8000-000000000099" },
  })
  await upsertConnectedAccount({
    ...connection,
    accessToken: "sample-collab-access",
    tokenType: "Bearer",
    scopes,
    expiresAt: new Date(Date.now() + 3_600_000),
  })
}

async function legacyTools(token: string) {
  const result = await den.request(token, "POST", "/mcp", {
    headers: { accept: "application/json, text/event-stream" },
    body: { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} },
  })
  assert.equal(result.status, 200, summary(result))
  const line = result.text.split("\n").find((entry) => entry.startsWith("data:"))
  const body: unknown = line ? JSON.parse(line.slice(5)) : result.body
  return list(field(body, "result", "tools")).map(({ name }) => String(name))
}

async function searchCapability(token: string, name: string) {
  const result = await den.callMcpTool(token, "search_capabilities", { query: name, type: "api", limit: 20 })
  assert.equal(result.status, 200, summary(result))
  assert.equal(result.isError, false, result.text)
  return list(field(result.structured ?? result.body, "matches")).some((match) => match.name === `native:microsoft-365:${name}`)
}

test("flag defaults off for all 10 collaboration tools and hides them from both MCP catalogs", async () => {
  await configure(allFeatures, allScopes)
  const token = await den.mintMcpToken(owner, orgId)
  const legacy = await legacyTools(token)

  for (const item of flagCases) {
    const result = await api(item.method, `${base}${item.route}`, item.body)
    assert.equal(result.status, 404, `${item.name}: ${summary(result)}`)
    assert.deepEqual(result.body, { error: "feature_disabled", feature: "microsoft365CollaborationTools" })
    assert.equal(await searchCapability(token, item.name), false, `${item.name} should be hidden from search_capabilities`)
    assert.equal(legacy.includes(item.name), false, `${item.name} should be hidden from legacy tools/list`)
  }
  assert.equal(graphCalls.length, 0)

  const existing = await api("GET", `${base}/mail-messages`)
  assert.equal(existing.status, 200, summary(existing))
})

test("enabling microsoft365CollaborationTools exposes all 10 tools while enforcing permissions and scopes", async () => {
  const enabled = await den.setFeature(orgId, "microsoft365CollaborationTools", true)
  assert.equal(enabled.status, 200, summary(enabled))

  // Other flags stay off
  const readRes = await api("GET", `${base}/mail-folders`)
  assert.equal(readRes.status, 404, summary(readRes))
  assert.deepEqual(readRes.body, { error: "feature_disabled", feature: "microsoft365ReadResources" })

  // Unauthenticated -> 401
  const unauth = await den.request(null, "GET", `${base}/sites/${siteId}/pages`, { orgId })
  assert.equal(unauth.status, 401, summary(unauth))

  // Features disabled on connector -> 409 needs_connection
  await configure([], allScopes)
  const callsBefore = graphCalls.length
  for (const item of flagCases) {
    const denied = await api(item.method, `${base}${item.route}`, item.body)
    assert.equal(denied.status, 409, `${item.name}: ${summary(denied)}`)
    assert.equal(field(denied.body, "error"), "needs_connection")
  }
  assert.equal(graphCalls.length, callsBefore)

  // Missing scopes on token -> 409 needs_connection
  await configure(allFeatures, ["User.Read"])
  for (const item of flagCases) {
    const denied = await api(item.method, `${base}${item.route}`, item.body)
    assert.equal(denied.status, 409, `${item.name}: ${summary(denied)}`)
    assert.equal(field(denied.body, "error"), "needs_connection")
  }
  assert.equal(graphCalls.length, callsBefore)
})

test("all 10 collaboration tools work end-to-end with paging, safety checks, and MCP discovery", async () => {
  await configure(allFeatures, allScopes)
  const token = await den.mintMcpToken(owner, orgId)
  const legacy = await legacyTools(token)
  for (const item of flagCases) {
    assert.equal(legacy.includes(item.name), true, `${item.name} missing from legacy tools/list`)
    assert.equal(await searchCapability(token, item.name), true, `${item.name} missing from search_capabilities`)
  }

  // 1. Chat members + pagination
  const membersPage1 = await api("GET", `${base}/teams-chats/${encodeURIComponent(chatId)}/members`)
  assert.equal(membersPage1.status, 200, summary(membersPage1))
  assert.equal(list(field(membersPage1.body, "members")).length, 1)
  assert.equal(field(membersPage1.body, "hasMore"), true)
  const nextToken = String(field(membersPage1.body, "nextPageToken"))
  const membersPage2 = await api("GET", `${base}/teams-chats/${encodeURIComponent(chatId)}/members?pageToken=${encodeURIComponent(nextToken)}`)
  assert.equal(membersPage2.status, 200, summary(membersPage2))
  assert.equal(list(field(membersPage2.body, "members"))[0]?.displayName, "Morgan Example")
  assert.equal(field(membersPage2.body, "hasMore"), false)

  // 2 & 3. Channel messages & thread replies (read)
  const chMsgs = await api("GET", `${base}/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages`)
  assert.equal(chMsgs.status, 200, summary(chMsgs))
  assert.equal(list(field(chMsgs.body, "messages"))[0]?.subject, "Launch update")

  const chReplies = await api("GET", `${base}/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages/${messageId}/replies`)
  assert.equal(chReplies.status, 200, summary(chReplies))
  assert.equal(list(field(chReplies.body, "replies"))[0]?.content, "Looks good")

  // 4 & 5. Channel post & reply (requires confirmSend: true)
  const unconfirmedPost = await api("POST", `${base}/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages`, {
    content: "No confirm",
  })
  assert.equal(unconfirmedPost.status, 400, summary(unconfirmedPost))

  const chPost = await api("POST", `${base}/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages`, {
    subject: "Weekly sync",
    content: "Hello channel",
    confirmSend: true,
  })
  assert.equal(chPost.status, 200, summary(chPost))
  assert.equal(field(chPost.body, "message", "id"), "new-channel-msg-1")

  const chReply = await api("POST", `${base}/teams/${teamId}/channels/${encodeURIComponent(channelId)}/messages/${messageId}/replies`, {
    content: "Thread reply",
    confirmSend: true,
  })
  assert.equal(chReply.status, 200, summary(chReply))
  assert.equal(field(chReply.body, "reply", "id"), "reply-2")

  // 6, 7 & 8. SharePoint site pages list, read, and URL resolution
  const pages = await api("GET", `${base}/sites/${siteId}/pages`)
  assert.equal(pages.status, 200, summary(pages))
  assert.equal(list(field(pages.body, "pages"))[0]?.title, "Engineering Guide")

  const page = await api("GET", `${base}/sites/${siteId}/pages/${pageId}`)
  assert.equal(page.status, 200, summary(page))
  assert.equal(field(page.body, "page", "sectionCount"), 1)
  assert.match(String(field(page.body, "page", "text")), /Always run checks/)

  const resolved = await api("GET", `${base}/site-page-by-link?url=${encodeURIComponent("https://contoso.sharepoint.com/sites/Engineering/SitePages/Guide.aspx")}`)
  assert.equal(resolved.status, 200, summary(resolved))
  assert.equal(field(resolved.body, "status"), "page")
  assert.equal(field(resolved.body, "page", "id"), pageId)

  const missingPage = await api("GET", `${base}/site-page-by-link?url=${encodeURIComponent("https://contoso.sharepoint.com/sites/Engineering/SitePages/Unknown.aspx")}`)
  assert.equal(missingPage.status, 200, summary(missingPage))
  assert.equal(field(missingPage.body, "status"), "not_found")

  const badUrl = await api("GET", `${base}/site-page-by-link?url=${encodeURIComponent("https://example.com/not-sharepoint.aspx")}`)
  assert.equal(badUrl.status, 400, summary(badUrl))

  // 9. Colleague calendar free/busy availability
  const avail = await api("POST", `${base}/calendar-availability`, {
    schedules: ["alex@example.com"],
    start: "2026-11-27T09:00:00Z",
    end: "2026-11-27T17:00:00Z",
    timeZone: "Europe/London",
    intervalMinutes: 30,
  })
  assert.equal(avail.status, 200, summary(avail))
  assert.equal(list(field(avail.body, "schedules"))[0]?.availabilityView, "0022000000000000")

  // 10. Update unsent Outlook draft + refuse non-draft
  const nonDraft = await api("PATCH", `${base}/mail-drafts/sent-msg-1`, { subject: "Should fail" })
  assert.equal(nonDraft.status, 400, summary(nonDraft))
  assert.equal(field(nonDraft.body, "error"), "invalid_request")

  const updatedDraft = await api("PATCH", `${base}/mail-drafts/${draftId}`, {
    subject: "Updated draft subject",
    body: "Updated body",
  })
  assert.equal(updatedDraft.status, 200, summary(updatedDraft))
  assert.equal(field(updatedDraft.body, "draft", "subject"), "Updated draft subject")
})
