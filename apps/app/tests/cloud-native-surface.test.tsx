import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { expect, spyOn, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"

import { clearDenSession, writeDenSettings } from "../src/app/lib/den"
import { DenAuthContext } from "../src/react-app/kernel/den-auth-context"
import { CloudNativeSurface } from "../src/react-app/domains/session/remote-threads/cloud-native-surface"
import type { RemoteThreadEntry } from "../src/react-app/domains/session/remote-threads/remote-thread-store"
import { cloudComposerState, dispatchCloudSurfaceTurn, prepareCloudSurfaceTurn } from "../src/react-app/domains/session/remote-threads/use-cloud-surface-props"
import { resolveCloudComposerPrompt } from "../src/react-app/domains/session/chat/cloud-composer-options"
import { sendWithRevertRollback } from "../src/react-app/domains/session/surface/safe-edit-resend"

const entry: RemoteThreadEntry = {
  organizationId: "org-test",
  start: { cloudChat: true, target: "cloud", title: "Cloud conversation", key: "test-thread", toolCallId: "test-call",
    ref: { sessionId: "ses_test" }, sessionId: "ses_test", workspaceId: null, prompt: null, computerId: null },
  version: null, status: null, stale: false, checkedAt: null, activeSince: null, firstSeenAt: 0, followedUpAt: null,
  followUpVersion: null, revivedAt: null, owners: {}, viewers: 0, lastViewedAt: 0,
}

const scope = "cloud:member-test:org-test"

test("leaves the Cloud fallback slot empty before the native engine is registered", () => {
  const html = renderToStaticMarkup(
    <DenAuthContext.Provider value={{ status: "signed_in", isSignedIn: true, user: null, error: null,
      verifiedIdentity: { principalId: "member-test", organizationId: "org-test" }, refresh: async () => undefined }}>
      <CloudNativeSurface entry={entry} scope={scope} navigation={{ scope, openParent: () => undefined }} />
    </DenAuthContext.Provider>,
  )
  expect(html).toBe("")
})

test("native drafts resolve library context and pasted text, and send attachment bytes through Den", async () => {
  const file = new File(["notes"], "notes.txt", { type: "text/plain" })
  const draft = cloudComposerState({
    mode: "prompt", text: "[connector Test] compare [pasted text 1] [attachment file]",
    parts: [{ type: "connector", name: "Test" }, { type: "paste", id: "paste", label: "1", text: "pasted notes", lines: 1 }],
    attachments: [{ id: "file", name: file.name, mimeType: file.type, size: file.size, kind: "file", file }],
    messageId: "msg_preserved",
  })
  const turn = await prepareCloudSurfaceTurn(draft, (state, text) => resolveCloudComposerPrompt(state, text, {
    skills: async () => [],
    connectors: async () => [{ id: "test", name: "Test", url: "https://tools.example.test/mcp", authType: "oauth",
      credentialMode: "per_member", exposeDirectly: false, connected: false, connectedAt: null, connectedForMe: false }],
  }), { agent: "plan", model: { providerId: "openwork", modelId: "gwm_test" } })
  expect(turn.prompt).toBe("Test compare pasted notes ")
  expect(turn.promptContext).toContain("cloud_connector_read")
  expect(turn.files).toEqual([{ name: "notes.txt", mime: "text/plain", data: "bm90ZXM=" }])

  const ownsDom = !GlobalRegistrator.isRegistered
  if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test" })
  const api = "https://api.example.test"
  const denFetch = spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ steered: true, messageId: "msg_preserved" }, { status: 202 }))
  try {
    writeDenSettings({ baseUrl: "https://app.example.test", apiBaseUrl: api, authToken: "fixture-session", activeOrgId: "org-test" }, { persistBootstrap: false })
    await dispatchCloudSurfaceTurn({ entry, turn, messageId: "msg_preserved", expectedBindingRevision: "revision-test", delivery: "steer" })
    expect(denFetch).toHaveBeenCalledTimes(1)
    const [url, init] = denFetch.mock.calls[0] ?? []
    expect(String(url)).toBe("https://app.example.test/api/den/v1/remote-sessions/send")
    expect(JSON.parse(String(init?.body))).toEqual({ sessionId: "ses_test", cloudChat: true, prompt: turn.prompt, messageId: "msg_preserved",
      expectedBindingRevision: "revision-test", delivery: "steer", files: turn.files, promptContext: turn.promptContext, model: turn.model, agent: turn.agent })
  } finally {
    denFetch.mockRestore()
    clearDenSession({ includeBaseUrls: true })
    if (ownsDom) await GlobalRegistrator.unregister()
  }
})

test("a folder file's path travels in the request Den receives, and other files stay as they were", async () => {
  const style = new File(["body{}"], "style.css", { type: "text/css" })
  const notes = new File(["notes"], "notes.txt", { type: "text/plain" })
  const draft = cloudComposerState({
    mode: "prompt", text: "Review [attachment style][attachment notes]", parts: [],
    attachments: [
      { id: "style", name: style.name, mimeType: style.type, size: style.size, kind: "file", file: style, path: "site/css/style.css" },
      { id: "notes", name: notes.name, mimeType: notes.type, size: notes.size, kind: "file", file: notes },
    ],
  })
  const turn = await prepareCloudSurfaceTurn(draft, async (_state, text) => ({ text }), {})
  const ownsDom = !GlobalRegistrator.isRegistered
  if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test" })
  const denFetch = spyOn(globalThis, "fetch").mockImplementation(async () =>
    Response.json({ queued: true, messageId: "msg_folder", position: 1 }, { status: 202 }))
  try {
    writeDenSettings({ baseUrl: "https://app.example.test", apiBaseUrl: "https://api.example.test", authToken: "fixture-session", activeOrgId: "org-test" }, { persistBootstrap: false })
    await dispatchCloudSurfaceTurn({ entry, turn, messageId: "msg_folder", expectedBindingRevision: null, delivery: "queue" })
    expect(JSON.parse(String(denFetch.mock.calls[0]?.[1]?.body)).delivery).toBe("queue")
    expect(JSON.parse(String(denFetch.mock.calls[0]?.[1]?.body)).files).toEqual([
      { name: "style.css", path: "site/css/style.css", mime: "text/css", data: "Ym9keXt9" },
      { name: "notes.txt", mime: "text/plain", data: "bm90ZXM=" },
    ])
  } finally {
    denFetch.mockRestore()
    clearDenSession({ includeBaseUrls: true })
    if (ownsDom) await GlobalRegistrator.unregister()
  }
})

test("edit/resend rolls back only when Den definitively rejects the replacement", async () => {
  const ownsDom = !GlobalRegistrator.isRegistered
  if (ownsDom) GlobalRegistrator.register({ url: "https://app.example.test" })
  const denFetch = spyOn(globalThis, "fetch")
    .mockImplementationOnce(async () => Response.json({ error: "binding_changed", message: "Computer changed." }))
    .mockImplementationOnce(async () => Response.json({ error: "cloud_run_outcome_unknown", retryable: false }))
  let rollback = 0
  let reverted = 0
  let refreshed = 0
  const submit = () => sendWithRevertRollback({
    revertMessageId: "msg_original",
    abort: async () => undefined,
    revert: async (messageId) => { expect(messageId).toBe("msg_original"); reverted += 1 },
    unrevert: async () => { rollback += 1 },
    prompt: () => dispatchCloudSurfaceTurn({ entry, turn: { prompt: "updated" }, messageId: "msg_new", expectedBindingRevision: null,
      onBindingChanged: () => { refreshed += 1 },
    }),
  })
  try {
    writeDenSettings({ baseUrl: "https://app.example.test", apiBaseUrl: "https://api.example.test", authToken: "fixture-session", activeOrgId: "org-test" }, { persistBootstrap: false })
    await expect(submit()).rejects.toThrow("Computer changed.")
    expect(rollback).toBe(1)
    expect(refreshed).toBe(1)
    await expect(submit()).rejects.toMatchObject({ admission: "unknown", messageID: "msg_new" })
    expect(reverted).toBe(2)
    expect(rollback).toBe(1)
  } finally {
    denFetch.mockRestore()
    clearDenSession({ includeBaseUrls: true })
    if (ownsDom) await GlobalRegistrator.unregister()
  }
})
