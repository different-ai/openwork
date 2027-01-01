import { useCallback, useEffect, useState } from "react"
import type { ClientExports, ExtensionSessionComputer, ExtensionSessionState, PageProps } from "@openwork/ui/modules"

const briefs = [
  { requestId: "interviews", title: "Interview guide", prompt: "Draft five questions for a first conversation with a video editor about their workflow." },
  { requestId: "launch", title: "Launch checklist", prompt: "Make a short checklist for publishing a product walkthrough. Start with audio and captions." },
] as const

const statusLabels = { idle: "Idle", working: "Working", needs_input: "Needs input", error: "Error" } as const
const statuses = ["working", "needs_input", "idle", "error"] as const
const rowStyle = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 } as const
const fieldStyle = { border: "1px solid var(--border)", borderRadius: "var(--radius)", background: "var(--background)", color: "inherit", padding: "6px 8px" } as const

type Brief = typeof briefs[number]
type RequestId = Brief["requestId"]
type OfficeProps = Pick<PageProps, "sessions" | "Button">

function Assignment({ brief, sessions, Button, chatRef, computerId, state, rememberChat, reportState }: OfficeProps & {
  brief: Brief
  chatRef?: string
  computerId: string
  state?: ExtensionSessionState
  rememberChat(requestId: RequestId, ref: string): void
  reportState(requestId: RequestId, state: ExtensionSessionState | undefined): void
}) {
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [followUp, setFollowUp] = useState("")
  const [statusUnavailable, setStatusUnavailable] = useState(false)
  const requestId = brief.requestId

  useEffect(() => {
    if (!sessions || !chatRef) return
    return sessions.subscribe(chatRef, next => {
      setStatusUnavailable(false)
      reportState(requestId, next)
    }, {
      onError: () => {
        setStatusUnavailable(true)
        reportState(requestId, undefined)
      },
    })
  }, [sessions, chatRef, requestId, reportState])

  async function act(action: () => Promise<void>, fallback: string) {
    setBusy(true)
    setFeedback("")
    try { await action() }
    catch (cause) { setFeedback(cause instanceof Error ? cause.message : fallback) }
    finally { setBusy(false) }
  }

  async function visit() {
    if (!sessions || busy) return
    await act(async () => {
      if (chatRef) return sessions.open(chatRef)
      const { ref } = await sessions.create(computerId ? { ...brief, computerId } : brief)
      rememberChat(requestId, ref)
      await sessions.open(ref)
    }, "Couldn’t open this chat.")
  }

  const canStop = state?.status === "working" || state?.status === "needs_input"

  async function stop() {
    if (!sessions || !chatRef || busy || !canStop) return
    await act(async () => {
      const { stopped } = await sessions.stop(chatRef)
      setFeedback(stopped ? "Chat stopped." : "No active work to stop.")
    }, "Couldn’t stop this chat.")
  }

  async function send() {
    const prompt = followUp.trim()
    if (!sessions || !chatRef || busy || !prompt) return
    await act(async () => {
      await sessions.send(chatRef, { requestId: `${requestId}-followup-${Date.now()}`, prompt })
      setFollowUp("")
      setFeedback("Follow-up sent.")
    }, "Couldn’t send the follow-up.")
  }

  const label = chatRef ? "Open chat" : "Start chat"
  return <section style={{ borderTop: "1px solid var(--border)", paddingBlock: 20 }}>
    <h2 style={{ fontWeight: 600 }}>{brief.title}</h2>
    <p style={{ marginBlock: 12 }}>{brief.prompt}</p>
    <div style={rowStyle}>
      <Button label={`${label}: ${brief.title}`} disabled={!sessions || busy} onClick={() => void visit()}>{label}</Button>
      {chatRef && <Button compact label={`Stop: ${brief.title}`} disabled={!sessions || busy || !canStop} onClick={() => void stop()}>Stop</Button>}
      {state && <span role="status" data-status={state.status} style={rowStyle}>
        <span style={{ background: "var(--muted)", borderRadius: "var(--radius)", padding: "2px 8px", fontSize: "var(--text-sm)", fontWeight: 500 }}>{statusLabels[state.status]}</span>
        {state.latestStep && <span style={{ color: "var(--muted-foreground)" }}>{state.latestStep}</span>}
      </span>}
      {statusUnavailable && <span role="status">Status unavailable</span>}
    </div>
    {chatRef && <div style={{ ...rowStyle, marginTop: 8 }}>
      <input aria-label={`Follow-up: ${brief.title}`} placeholder="Send a follow-up…" value={followUp} disabled={!sessions || busy}
        onChange={event => setFollowUp(event.currentTarget.value)} onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void send()
          }
        }} style={{ ...fieldStyle, flex: "1 1 180px", minWidth: 0 }} />
      <Button compact label={`Send follow-up: ${brief.title}`} disabled={!sessions || busy || !followUp.trim()} onClick={() => void send()}>Send</Button>
    </div>}
    {feedback && <p role="status" style={{ marginTop: 8 }}>{feedback}</p>}
  </section>
}

function chatKey(storageKey: string, requestId: RequestId) {
  return `swarm-office:${storageKey}:${requestId}`
}

function Goal({ sessions, Button }: OfficeProps) {
  const storageKey = sessions?.storageKey
  const [refs, setRefs] = useState<Partial<Record<RequestId, string>>>(() => {
    const saved: Partial<Record<RequestId, string>> = {}
    if (storageKey) for (const { requestId } of briefs) {
      const ref = localStorage.getItem(chatKey(storageKey, requestId))
      if (ref) saved[requestId] = ref
    }
    return saved
  })
  const [states, setStates] = useState<Partial<Record<RequestId, ExtensionSessionState>>>({})
  const [computers, setComputers] = useState<ExtensionSessionComputer[]>([])
  const [computerId, setComputerId] = useState("")

  useEffect(() => {
    if (!sessions) return
    const controller = new AbortController()
    void sessions.computers({ signal: controller.signal }).then(next => {
      if (controller.signal.aborted) return
      setComputers(next)
      setComputerId(current => next.some(computer => computer.id === current && computer.online) ? current : "")
    }).catch(() => {
      if (controller.signal.aborted) return
      setComputers([])
      setComputerId("")
    })
    return () => controller.abort()
  }, [sessions])

  const reportState = useCallback((requestId: RequestId, state: ExtensionSessionState | undefined) => {
    setStates(current => ({ ...current, [requestId]: state }))
  }, [])

  function rememberChat(requestId: RequestId, ref: string) {
    if (!storageKey) return
    localStorage.setItem(chatKey(storageKey, requestId), ref)
    setRefs(current => ({ ...current, [requestId]: ref }))
  }

  const started = briefs.filter(({ requestId }) => refs[requestId]).length
  const counts = statuses.flatMap(status => {
    const count = briefs.filter(({ requestId }) => states[requestId]?.status === status).length
    return count ? [`${count} ${status === "error" && count > 1 ? "errors" : statusLabels[status].toLowerCase()}`] : []
  })
  return <>
    <header style={{ ...rowStyle, justifyContent: "space-between", marginBottom: 12 }}>
      <strong>Goal: Product launch prep</strong>
      <p role="status" style={{ color: "var(--muted-foreground)" }}>{[`${started}/${briefs.length} started`, ...counts].join(" · ")}</p>
    </header>
    {!sessions && <p>Install this release in OpenWork to start Cloud chats.</p>}
    {computers.length > 0 && <label style={{ ...rowStyle, marginBottom: 12 }}>
      Computer
      <select aria-label="Computer" value={computerId} onChange={event => setComputerId(event.currentTarget.value)} style={fieldStyle}>
        <option value="">Cloud (default)</option>
        {computers.map(computer => <option key={computer.id} value={computer.id} disabled={!computer.online}>
          {computer.label}{!computer.online && " (offline)"}
        </option>)}
      </select>
    </label>}
    {briefs.map(brief => <Assignment key={brief.requestId} {...{ brief, sessions, Button, computerId, rememberChat, reportState }}
      chatRef={refs[brief.requestId]} state={states[brief.requestId]} />)}
  </>
}

function Office({ sessions, Button }: PageProps) {
  return <article style={{ maxWidth: 640, margin: "auto", padding: 32 }}>
    <h1 style={{ fontSize: 22, fontWeight: 600, marginBottom: 20 }}>Swarm Office</h1>
    <Goal key={sessions?.storageKey} sessions={sessions} Button={Button} />
  </article>
}

export const sidebar = { top: { label: "Swarm Office", href: "@office", icon: "notebook" } } satisfies ClientExports["sidebar"]
export const content = { "@office": { label: "Swarm Office", render: Office } } satisfies ClientExports["content"]
