import assert from "node:assert/strict"
import { test } from "node:test"
import {
  MicrosoftGraphClient,
  MicrosoftGraphNotDraftError,
  extractMicrosoftCalendarSchedules,
  extractMicrosoftTeamsChannelMessages,
  extractMicrosoftTeamsChatMembers,
} from "../src/capability-sources/microsoft-graph.js"
import {
  InvalidSitePageUrlError,
  extractSitePageCanvas,
  parseSharePointPageUrl,
  resolveMicrosoftSitePageByLink,
} from "../src/capability-sources/microsoft-site-pages.js"

test("parseSharePointPageUrl parses valid SitePages .aspx links and rejects unsafe or non-page links", () => {
  assert.deepEqual(
    parseSharePointPageUrl("https://contoso.sharepoint.com/sites/Engineering/SitePages/Release%20Notes.aspx"),
    {
      hostname: "contoso.sharepoint.com",
      sitePath: "sites/Engineering",
      pageName: "Release Notes.aspx",
      normalizedPath: "/sites/engineering/sitepages/release notes.aspx",
    },
  )
  assert.deepEqual(
    parseSharePointPageUrl("https://contoso.sharepoint.com/SitePages/Home.aspx"),
    {
      hostname: "contoso.sharepoint.com",
      sitePath: "",
      pageName: "Home.aspx",
      normalizedPath: "/sitepages/home.aspx",
    },
  )
  assert.equal(parseSharePointPageUrl("http://contoso.sharepoint.com/sites/Engineering/SitePages/Home.aspx"), null)
  assert.equal(parseSharePointPageUrl("https://example.com/sites/Engineering/SitePages/Home.aspx"), null)
  assert.equal(parseSharePointPageUrl("https://contoso.sharepoint.com/sites/Engineering/Shared%20Documents/file.docx"), null)
  assert.equal(parseSharePointPageUrl("https://contoso.sharepoint.com/sites/Engineering/SitePages/../secret.aspx"), null)
  assert.equal(parseSharePointPageUrl("https://user:pass@contoso.sharepoint.com/SitePages/Home.aspx"), null)
})

test("extractSitePageCanvas strips HTML, counts unsupported web parts, and bounds output length", () => {
  const layout = {
    horizontalSections: [
      {
        layout: "oneColumn",
        columns: [
          {
            webparts: [
              { innerHtml: "<h2>Launch &amp; Rollout</h2><p>Pilot starts <b>Monday</b>.<br/>See checklist.</p>" },
              { data: { title: "Hero Banner", description: "Quarterly goals" } },
              { webPartType: "customWidget" },
            ],
          },
        ],
      },
    ],
    verticalSection: {
      webparts: [{ innerHtml: "<ul><li>Owner: Alex</li><li>Status: Ready</li></ul>" }],
    },
  }
  const full = extractSitePageCanvas(layout, 10_000)
  assert.equal(full.sectionCount, 2)
  assert.equal(full.truncated, false)
  assert.equal(full.sections[0]?.unsupportedWebPartCount, 1)
  assert.match(full.text, /Launch & Rollout/)
  assert.match(full.text, /Pilot starts Monday\./)
  assert.match(full.text, /Hero Banner/)
  assert.match(full.text, /- Owner: Alex/)

  const bounded = extractSitePageCanvas(layout, 20)
  assert.equal(bounded.truncated, true)
  assert.ok(bounded.text.length <= 20)
})

test("extractors normalize Teams chat members, channel messages, and calendar schedules", () => {
  const members = extractMicrosoftTeamsChatMembers({
    value: [
      { id: "m1", displayName: "Alex Example", email: "alex@example.com", userId: "u1", roles: ["owner"] },
      { id: "", userId: "" },
    ],
  })
  assert.deepEqual(members, [
    { id: "m1", displayName: "Alex Example", email: "alex@example.com", userId: "u1", roles: ["owner"] },
  ])

  const messages = extractMicrosoftTeamsChannelMessages({
    value: [
      {
        id: "cm1",
        createdDateTime: "2026-11-28T10:00:00Z",
        lastModifiedDateTime: "2026-11-28T10:05:00Z",
        subject: "Weekly Update",
        messageType: "message",
        body: { contentType: "html", content: "<p>All green</p>" },
        from: { user: { id: "u1", displayName: "Alex Example" } },
        webUrl: "https://teams.microsoft.com/l/message/cm1",
      },
    ],
  })
  assert.equal(messages.length, 1)
  assert.equal(messages[0]?.subject, "Weekly Update")
  assert.equal(messages[0]?.messageType, "message")
  assert.equal(messages[0]?.from?.name, "Alex Example")

  const schedules = extractMicrosoftCalendarSchedules({
    value: [
      {
        scheduleId: "alex@example.com",
        availabilityView: "002200",
        scheduleItems: [
          {
            status: "busy",
            isPrivate: true,
            subject: "Private HR topic that must not leak",
            start: { dateTime: "2026-11-27T10:00:00.0000000", timeZone: "Europe/London" },
            end: { dateTime: "2026-11-27T11:00:00.0000000", timeZone: "Europe/London" },
          },
        ],
        workingHours: {
          daysOfWeek: ["monday", "tuesday"],
          startTime: "09:00:00.0000000",
          endTime: "17:00:00.0000000",
          timeZone: { name: "GMT Standard Time" },
        },
      },
    ],
  })
  assert.equal(schedules.length, 1)
  assert.equal(schedules[0]?.availabilityView, "002200")
  assert.equal(schedules[0]?.scheduleItems[0]?.status, "busy")
  assert.equal(schedules[0]?.scheduleItems[0]?.isPrivate, true)
  assert.equal("subject" in (schedules[0]?.scheduleItems[0] ?? {}), false)
  assert.equal(schedules[0]?.workingHours?.timeZone, "GMT Standard Time")
})

test("updateMailDraft checks isDraft first and refuses non-draft messages", async () => {
  const requests: Array<{ method: string; url: string; body?: string }> = []
  const client = new MicrosoftGraphClient({
    accessToken: "sample-token",
    baseUrl: "https://graph.example.test/v1.0",
    fetch: async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url
      const method = init?.method ?? "GET"
      const body = typeof init?.body === "string" ? init.body : undefined
      requests.push({ method, url, body })
      if (url.includes("non-draft-id")) {
        return new Response(JSON.stringify({ id: "non-draft-id", isDraft: false }), { status: 200 })
      }
      if (method === "GET") {
        return new Response(JSON.stringify({ id: "draft-1", isDraft: true }), { status: 200 })
      }
      return new Response(JSON.stringify({
        id: "draft-1",
        isDraft: true,
        subject: "Updated subject",
        body: { contentType: "HTML", content: "<p>Updated</p>" },
        toRecipients: [{ emailAddress: { name: "", address: "alex@example.com" } }],
      }), { status: 200 })
    },
  })

  await assert.rejects(
    () => client.updateMailDraft("non-draft-id", { subject: "Nope" }),
    MicrosoftGraphNotDraftError,
  )
  assert.equal(requests.length, 1)

  const updated = await client.updateMailDraft("draft-1", {
    subject: "Updated subject",
    body: "<p>Updated</p>",
    bodyContentType: "html",
    to: ["alex@example.com"],
  })
  assert.equal(updated.subject, "Updated subject")
  assert.equal(updated.isDraft, true)
  assert.equal(requests[2]?.method, "PATCH")
  assert.deepEqual(JSON.parse(requests[2]?.body ?? "{}"), {
    subject: "Updated subject",
    body: { contentType: "HTML", content: "<p>Updated</p>" },
    toRecipients: [{ emailAddress: { address: "alex@example.com" } }],
  })
})

test("resolveMicrosoftSitePageByLink resolves site, matches across pages, and reads canvas layout", async () => {
  const tokenMap = new Map<string, { list: string; url: string }>()
  let counter = 0
  const client = new MicrosoftGraphClient({
    accessToken: "sample-token",
    baseUrl: "https://graph.example.test/v1.0",
    pageTokens: {
      seal(page) {
        const key = `tok-${++counter}`
        tokenMap.set(key, page)
        return key
      },
      open(token) {
        return tokenMap.get(token) ?? null
      },
    },
    fetch: async (input) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url)
      if (url.pathname === "/v1.0/sites/contoso.sharepoint.com:/sites/Engineering") {
        return new Response(JSON.stringify({
          id: "contoso.sharepoint.com,site-1,web-1",
          displayName: "Engineering",
          webUrl: "https://contoso.sharepoint.com/sites/Engineering",
          description: "Eng hub",
        }), { status: 200 })
      }
      if (url.pathname === "/v1.0/sites/contoso.sharepoint.com,site-1,web-1/pages/microsoft.graph.sitePage") {
        if (url.searchParams.get("$skiptoken") === "p2") {
          return new Response(JSON.stringify({
            value: [{
              id: "page-2",
              name: "Architecture.aspx",
              title: "Architecture Overview",
              webUrl: "https://contoso.sharepoint.com/sites/Engineering/SitePages/Architecture.aspx",
            }],
          }), { status: 200 })
        }
        return new Response(JSON.stringify({
          value: [{
            id: "page-1",
            name: "Home.aspx",
            title: "Home",
            webUrl: "https://contoso.sharepoint.com/sites/Engineering/SitePages/Home.aspx",
          }],
          "@odata.nextLink": "https://graph.example.test/v1.0/sites/contoso.sharepoint.com,site-1,web-1/pages/microsoft.graph.sitePage?$skiptoken=p2",
        }), { status: 200 })
      }
      if (url.pathname === "/v1.0/sites/contoso.sharepoint.com,site-1,web-1/pages/page-2/microsoft.graph.sitePage") {
        return new Response(JSON.stringify({
          id: "page-2",
          name: "Architecture.aspx",
          title: "Architecture Overview",
          webUrl: "https://contoso.sharepoint.com/sites/Engineering/SitePages/Architecture.aspx",
          canvasLayout: {
            horizontalSections: [{ layout: "oneColumn", columns: [{ webparts: [{ innerHtml: "<p>System overview</p>" }] }] }],
          },
        }), { status: 200 })
      }
      return new Response(JSON.stringify({ error: "not_found" }), { status: 404 })
    },
  })

  const found = await resolveMicrosoftSitePageByLink(client, "https://contoso.sharepoint.com/sites/Engineering/SitePages/Architecture.aspx")
  assert.equal(found.status, "page")
  assert.equal(found.page.id, "page-2")
  assert.equal(found.page.sectionCount, 1)
  assert.equal(found.page.text, "System overview")

  const missing = await resolveMicrosoftSitePageByLink(client, "https://contoso.sharepoint.com/sites/Engineering/SitePages/Missing.aspx")
  assert.equal(missing.status, "not_found")

  await assert.rejects(
    () => resolveMicrosoftSitePageByLink(client, "https://contoso.sharepoint.com/sites/Engineering/Shared%20Documents/deck.pptx"),
    InvalidSitePageUrlError,
  )
})
