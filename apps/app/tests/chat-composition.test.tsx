import { afterAll, afterEach, expect, test } from "bun:test"
import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { act, type ReactNode } from "react"
import type { Root } from "react-dom/client"
import type { UIMessage } from "ai"
import type { ClientApp, UI } from "@openwork/ui/modules"

const ownedDom = !GlobalRegistrator.isRegistered
if (ownedDom) GlobalRegistrator.register({ url: "https://web.example/" })
const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT")
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true)
const { createRoot } = await import("react-dom/client")
const { compose, createPartHost, PublicParts } = await import("@openwork/ui/modules")
const { PlatformProvider, createDefaultPlatform } = await import("../src/react-app/kernel/platform")
const { MessageListProvider } = await import("../src/components/chat/message-list-provider")
const { MessageList } = await import("../src/components/chat/message-list")
const { currentLocale } = await import("../src/i18n")
const { formatMessageTimestamp } = await import("../src/components/chat/utils")
const { RemoteTranscriptView } = await import("../src/react-app/design-system/readonly-transcript-view")
const { createPortableReplyCopyAdapter } = await import("../src/react-app/domains/session/surface/message-copy-actions")
const { presentOpencodeSessionError } = await import("../src/react-app/domains/session/sync/session-error")
const { createSessionErrorUIMessage } = await import("../src/react-app/domains/session/sync/usechat-adapter")
const platform = createDefaultPlatform()
let mounted: { root: Root; container: HTMLElement } | undefined

afterEach(async () => {
  if (!mounted) return
  const { root, container } = mounted
  await act(async () => root.unmount())
  container.remove()
  mounted = undefined
})
afterAll(async () => {
  Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", previousAct)
  if (ownedDom) await GlobalRegistrator.unregister()
})

function plan(chat: UI["chat"]) {
  const app: ClientApp = {
    id: "example", name: "Example", version: "1",
    sources: [{
      id: "reviewed", name: "Reviewed", version: "1", digest: "test", entry: "chat.tsx", files: [], permissions: [],
      features: { transcript: { ui: { chat } } },
    }],
  }
  return compose(app, { app, workspaceId: "workspace", recording: false })
}

function mount(chat: UI["chat"]) {
  const { parts, report } = plan(chat)
  expect(report.features[0]?.error).toBeUndefined()
  const environment = { host: createPartHost(parts) }
  const container = document.createElement("div")
  document.body.append(container)
  const root = createRoot(container)
  mounted = { root, container }
  const show = (children: ReactNode) => act(async () => root.render(
    <PublicParts environment={environment} plan={parts}>
      <PlatformProvider value={platform}>{children}</PlatformProvider>
    </PublicParts>,
  ))
  return { container, host: environment.host, show }
}

const user: UIMessage = {
  id: "prompt", role: "user", metadata: { opencode: { created: 500 } },
  parts: [{ type: "text", text: "Private prompt." }],
}
function reply(text: string): UIMessage {
  return {
    id: "answer", role: "assistant", parts: [{ type: "text", text }],
    metadata: { opencode: { created: 1000, completed: 8000, replyModel: {
      providerID: "anthropic", modelID: "claude-sonnet", name: "Claude Sonnet", resolved: true,
    } } },
  }
}
const noop = () => {}
const portableReplyCopy = createPortableReplyCopyAdapter({ enabled: true })
function conversation(messages: UIMessage[], streaming = false, edit: (id: string, text: string) => void = noop) {
  return (
    <MessageListProvider workspaceId="workspace" sessionId="session" showThinking={false} developerMode={false}
      displaySuggestions={false} providerConnectedCount={0} dispatchAction={noop} setPrompt={noop}
      onRevertToUserMessage={noop} onEditUserMessage={edit} onForkAtMessage={noop} onResumeInterrupted={noop}
      onMcpReconnect={async () => "connected"} onMcpReopenAuthorization={async () => {}} portableReplyCopy={portableReplyCopy}>
      <MessageList messages={messages} status={streaming ? "streaming" : "ready"} activityStatus={streaming ? "responding" : "idle"} />
    </MessageListProvider>
  )
}

test("presentation edits and restore preserve native timestamps, focus, edit dispatch and markdown", async () => {
  const { show, container, host } = mount({
    message: {
      timestamp: { wrap: ({ children, role }) => <i data-clock={role}>{children}</i> },
      actions: {
        copy: { label: "Copy text", icon: () => <span data-copy-icon="" /> },
        edit: { label: "Revise" },
      },
    },
    reply: { duration: { label: "Complete" } },
  })
  const edits: string[][] = []
  await show(conversation([user, reply("**Private** reply.")], false, (id, text) => edits.push([id, text])))
  expect(container.querySelectorAll('[aria-label="Copy text"] [data-copy-icon]')).toHaveLength(2)
  const clock = container.querySelector('[data-clock="user"]')
  expect(clock?.textContent).toBe(formatMessageTimestamp(500))
  expect(clock?.parentElement?.title).toBe(new Date(500).toLocaleString(currentLocale()))
  expect(container.querySelector('[data-testid="completed-work-rail"]')?.textContent).toBe("Complete")
  const prose = container.querySelector("[data-assistant-reply-prose] strong")
  expect(prose?.textContent).toBe("Private")
  const edit = container.querySelector<HTMLButtonElement>('[aria-label="Revise"]')
  if (!edit) throw new Error("Missing native edit control")
  await act(async () => { edit.click(); edit.focus() })
  expect(edits).toEqual([["prompt", "Private prompt."]])
  await act(async () => host.commit(new Map()))
  expect(document.activeElement).toBe(edit)
  expect(edit.getAttribute("aria-label")).toBe("Edit message")
  expect(container.querySelectorAll('[aria-label="Copy message"]')).toHaveLength(2)
  expect(container.querySelector("[data-assistant-reply-prose] strong")).toBe(prose)
  expect(container.querySelector('[data-testid="completed-work-rail"]')?.textContent).toBe("Worked for 7s")
  expect(container.querySelector("[data-clock]")).toBeNull()
})

test("streaming updates the native prose without re-running additions or passing content through props", async () => {
  const bodies: unknown[] = []
  const models: unknown[] = []
  const { show, container } = mount({
    message: { body: { before: [{ id: "header", render: props => { bodies.push(props); return <span data-header={props.role} /> } }] } },
    reply: { model: { after: [{ id: "notice", render: props => { models.push(props); return null } }] } },
  })
  await show(conversation([user, reply("One")], true))
  const body = container.querySelector("[data-assistant-reply-prose]")
  expect(body?.previousElementSibling?.getAttribute("data-header")).toBe("assistant")
  for (const text of ["One two", "One two three"]) await show(conversation([user, reply(text)], true))
  expect(container.querySelector("[data-assistant-reply-prose]")).toBe(body)
  expect(body?.textContent).toBe("One two three")
  expect(bodies).toEqual([{ role: "user", readOnly: false }, { role: "assistant", readOnly: false }])
  expect(models).toEqual([{ live: true, hasLogo: true }])
  await show(conversation([user, reply("One two three")]))
  expect(models.at(-1)).toEqual({ live: false, hasLogo: true })
})

test("the remote transcript offers no editing, branching, retry or recovery commands to an extension", async () => {
  const errors: unknown[] = []
  const { show, container, host } = mount({
    message: {
      actions: { edit: { label: "Revise" }, branch: { label: "Fork" }, revert: { label: "Undo" } },
      error: { after: [{ id: "notice", render: props => { errors.push(props); return null } }], remedy: { label: "Fix" } },
    },
  })
  const display = presentOpencodeSessionError({ name: "APIError", data: { statusCode: 401, message: "api_key_expired" } })
  const failure = createSessionErrorUIMessage("last", display)
  await show(<RemoteTranscriptView threadKey="example" messages={[user, reply("Answer."), failure]}
    running={false} showThinking={false} developerMode={false} />)
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(display.title)
  expect(container.querySelector('[data-testid="session-error-resume"]')).toBeNull()
  expect(container.querySelector('[aria-label="Copy message"]')).not.toBeNull()
  for (const key of ["actions.edit", "actions.revert", "actions.branch", "error.remedy"]) {
    expect(host.count("chat.message." + key)).toBe(0)
  }
  expect(errors.at(-1)).toEqual({ state: "failed", readOnly: true, canRetry: false })
  await show(conversation([user, failure]))
  expect(errors.at(-1)).toEqual({ state: "failed", readOnly: false, canRetry: true })
  expect(container.querySelector('[data-testid="session-error-gateway-connect"]')?.textContent).toBe("Fix")
  expect(container.querySelector('[data-testid="session-error-resume"]')).not.toBeNull()
})

test("untyped module code cannot take ownership of private body rendering or write callbacks", () => {
  for (const path of [{ body: { render: () => null } }, { actions: { edit: { action: () => {} } } }, { error: { wrap: () => null } }]) {
    const { parts, report } = plan({ message: Object.assign({ timestamp: {} }, path as unknown) })
    expect(report.features[0]?.error).toBeDefined()
    expect(parts.size).toBe(0)
  }
})
