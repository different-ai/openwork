import { useCallback, useEffect, useState } from "react"
import type { ClientExports, ExtensionSessionComputer, ExtensionSessionState, PageProps } from "@openwork/ui/modules"
import { Review } from "./review"

const briefs = [
  { requestId: "interviews", title: "Interview guide", prompt: "Draft five questions for a first conversation with a video editor about their workflow." },
  { requestId: "launch", title: "Launch checklist", prompt: "Make a short checklist for publishing a product walkthrough. Start with audio and captions." },
] as const

const statusLabels = { idle: "Idle", working: "Working", needs_input: "Needs input", stopped: "Stopped", error: "Error" } as const
const statuses = ["working", "needs_input", "idle", "stopped", "error"] as const
const rowStyle = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 } as const
const fieldStyle = { border: "1px solid var(--border)", borderRadius: "var(--radius)", background: "var(--background)", color: "inherit", padding: "6px 8px" } as const

type Brief = typeof briefs[number]
type RequestId = Brief["requestId"]
type OfficeProps = Pick<PageProps, "sessions" | "Button">

function assignmentStatus(state?: ExtensionSessionState) {
  if (state?.status === "error" && (state.errorCode === "aborted" || state.errorCode === "MessageAbortedError")) return "stopped"
  return state?.status
}

function readStorage(key: string) {
  try { return localStorage.getItem(key) }
  catch { return null }
}

function writeStorage(key: string, value: string) {
  try { localStorage.setItem(key, value) }
  catch {}
}

function Assignment({ brief, sessions, Button, chatRef, computerId, state, rememberChat, reportState }: OfficeProps & {
  brief: Brief
  chatRef?: string
  computerId: string
  state?: ExtensionSessionState
  rememberChat(requestId: RequestId, ref: string): void
  reportState(requestId: RequestId, state: ExtensionSessionState | undefined): void
}) {
  const [opening, setOpening] = useState(false)
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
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

  async function visit() {
    if (!sessions || opening) return
    setOpening(true)
    setFeedback("")
    try {
      if (chatRef) {
        await sessions.open(chatRef)
        return
      }
      const { ref } = await sessions.create(computerId ? { ...brief, computerId } : brief)
      rememberChat(requestId, ref)
      await sessions.open(ref)
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t open this chat.")
    } finally { setOpening(false) }
  }

  async function stop() {
    if (!sessions || !chatRef || stopping) return
    setStopping(true)
    setFeedback("")
    try {
      const { stopped } = await sessions.stop(chatRef)
      setFeedback(stopped ? "Chat stopped." : "No active work to stop.")
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t stop this chat.")
    } finally { setStopping(false) }
  }

  async function send() {
    const prompt = followUp.trim()
    if (!sessions || !chatRef || sending || !prompt) return
    setSending(true)
    setFeedback("")
    try {
      const delivery = state?.status === "working" ? "queue" as const : undefined
      const result = await sessions.send(chatRef, { prompt, ...(delivery ? { delivery } : {}) })
      setFollowUp("")
      setFeedback(result.queued ? "Follow-up queued." : "Follow-up sent.")
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t send the follow-up.")
    } finally { setSending(false) }
  }

  const label = chatRef ? "Open chat" : "Start chat"
  const status = assignmentStatus(state)
  return <section style={{ borderTop: "1px solid var(--border)", paddingBlock: 20 }}>
    <h2 style={{ fontWeight: 600 }}>{brief.title}</h2>
    <p style={{ marginBlock: 12 }}>{brief.prompt}</p>
    <div style={rowStyle}>
      <Button label={`${label}: ${brief.title}`} disabled={!sessions || opening} onClick={() => void visit()}>{label}</Button>
      {chatRef && <Button compact label={`Stop: ${brief.title}`} disabled={!sessions || stopping} onClick={() => void stop()}>Stop</Button>}
      {status && <span role="status" data-status={status} style={rowStyle}>
        <span style={{ background: "var(--muted)", borderRadius: "var(--radius)", padding: "2px 8px", fontSize: "var(--text-sm)", fontWeight: 500 }}>{statusLabels[status]}</span>
        {state?.latestStep && <span style={{ color: "var(--muted-foreground)" }}>{state.latestStep}</span>}
      </span>}
      {statusUnavailable && <span role="status">Status unavailable</span>}
    </div>
    {chatRef && <div style={{ ...rowStyle, marginTop: 8 }}>
      <input aria-label={`Follow-up: ${brief.title}`} placeholder="Send a follow-up…" value={followUp} disabled={!sessions || sending}
        onChange={event => {
          setFollowUp(event.currentTarget.value)
          if (feedback) setFeedback("")
        }} onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void send()
          }
        }} style={{ ...fieldStyle, flex: "1 1 180px", minWidth: 0 }} />
      <Button compact label={`Send follow-up: ${brief.title}`} disabled={!sessions || sending || !followUp.trim()} onClick={() => void send()}>Send</Button>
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
      const ref = readStorage(chatKey(storageKey, requestId))
      if (ref) saved[requestId] = ref
    }
    return saved
  })
  const [states, setStates] = useState<Partial<Record<RequestId, ExtensionSessionState>>>({})
  const [computers, setComputers] = useState<ExtensionSessionComputer[]>([])
  const [computerId, setComputerId] = useState("")

  const rememberChat = useCallback((requestId: RequestId, ref: string) => {
    if (storageKey) writeStorage(chatKey(storageKey, requestId), ref)
    setRefs(current => current[requestId] === ref ? current : { ...current, [requestId]: ref })
  }, [storageKey])

  useEffect(() => {
    if (!sessions) return
    const controller = new AbortController()
    for (const { requestId } of briefs) {
      if (refs[requestId]) continue
      void sessions.find(requestId, { signal: controller.signal }).then(found => {
        if (!controller.signal.aborted && found?.ref) rememberChat(requestId, found.ref)
      }).catch(() => {})
    }
    return () => controller.abort()
  }, [sessions, rememberChat])

  useEffect(() => {
    if (!sessions) return
    const controller = new AbortController()
    void sessions.computers({ signal: controller.signal }).then(next => {
      if (controller.signal.aborted) return
      setComputers(next)
      setComputerId(current => next.some(computer => computer.id === current && (computer.online || computer.startsWhenNeeded)) ? current : "")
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

  const started = briefs.filter(({ requestId }) => refs[requestId]).length
  const counts = statuses.flatMap(status => {
    const count = briefs.filter(({ requestId }) => assignmentStatus(states[requestId]) === status).length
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
        {computers.map(computer => <option key={computer.id} value={computer.id} disabled={!computer.online && !computer.startsWhenNeeded}>
          {computer.label}{!computer.online && !computer.startsWhenNeeded && " (offline)"}
        </option>)}
      </select>
    </label>}
    {briefs.map(brief => <Assignment key={brief.requestId} {...{ brief, sessions, Button, computerId, rememberChat, reportState }}
      chatRef={refs[brief.requestId]} state={states[brief.requestId]} />)}
    {sessions?.channels && refs.interviews && refs.launch && <Review key={`${refs.interviews}:${refs.launch}`}
      sessions={sessions} channels={sessions.channels} Button={Button} interviews={refs.interviews} launch={refs.launch} />}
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
