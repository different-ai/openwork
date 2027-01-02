import { useEffect, useRef, useState } from "react"
import type { ExtensionSessionChannels, ExtensionSessionMessage, PageProps } from "@openwork/ui/modules"

const names = { interviews: "Interviewer", launch: "Producer" } as const
const key = "recording-check-review"
const stateLabels = { queued: "Queued", delivered: "Delivered", replied: "Replied", failed: "Failed", stopped: "Stopped" }

type ReviewProps = Pick<PageProps, "Button"> & {
  sessions: NonNullable<PageProps["sessions"]>
  channels: ExtensionSessionChannels
  interviews: string
  launch: string
}

export function Review({ sessions, channels, Button, interviews, launch }: ReviewProps) {
  const storageKey = `swarm-office:${sessions.storageKey}:${key}:${interviews}:${launch}`
  const [id, setId] = useState(() => {
    try { return localStorage.getItem(storageKey) }
    catch { return null }
  })
  const [messages, setMessages] = useState<ExtensionSessionMessage[]>([])
  const [stopped, setStopped] = useState(false)
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [readFailed, setReadFailed] = useState(false)
  const [retry, setRetry] = useState(() => {
    try { return id ? localStorage.getItem(`${storageKey}:pending`) : null }
    catch { return null }
  })
  const pending = useRef(false)
  const last = messages.at(-1)
  const failed = last?.state === "failed" ? last.id : null

  useEffect(() => {
    if (!id) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    async function update(channelId: string) {
      try {
        let page
        const history: ExtensionSessionMessage[] = []
        do {
          page = await channels.read(channelId, { after: history.at(-1)?.sequence, signal })
          if (signal.aborted) return
          history.push(...page.messages)
        } while (page.more)
        if (page.stopped) setStopped(true)
        setMessages(history)
        setReadFailed(false)
        if (page.stopped) return
      } catch {
        if (signal.aborted) return
        setMessages([])
        setReadFailed(true)
      }
      if (!signal.aborted) timer = setTimeout(() => void update(channelId), document.hidden ? 30_000 : 5000)
    }
    void update(id)
    return () => { controller.abort(); clearTimeout(timer) }
  }, [channels, id])

  async function act(stop: boolean) {
    if (pending.current || stopped) return
    pending.current = true
    setBusy(true)
    setFeedback("")
    try {
      if (id && stop) {
        if ((await channels.stop(id)).stopped) setStopped(true)
      } else {
        const opened = await channels.open({ key, participants: [
          { id: "interviews", ref: interviews, name: names.interviews, description: "Prepare interview questions." },
          { id: "launch", ref: launch, name: names.launch, description: "Check recording and publishing requirements." },
        ] })
        setId(opened.id)
        setStopped(opened.stopped)
        try { localStorage.setItem(storageKey, opened.id) } catch {}
        if (!opened.stopped) {
          const requestId = opened.id === id && (retry || failed) || opened.id
          setRetry(requestId)
          try { localStorage.setItem(`${storageKey}:pending`, requestId) } catch {}
          await sessions.send(interviews, {
            channelId: opened.id, requestId, delivery: "queue",
            prompt: "Ask the producer which recording check to add to the interview guide.",
          })
          setRetry(null)
          try { localStorage.removeItem(`${storageKey}:pending`) } catch {}
        }
      }
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t update chat messaging.")
    } finally { pending.current = false; setBusy(false) }
  }

  const label = id ? "Stop messaging" : "Ask for review"
  return <section style={{ borderTop: "1px solid var(--border)", paddingBlock: 20 }}>
    <h2 style={{ fontWeight: 600, marginBottom: 8 }}>Chat review</h2>
    {!stopped && <Button label={label} disabled={busy} onClick={() => void act(!!id)}>{label}</Button>}
    {(failed || retry) && !busy && !stopped && !readFailed && <Button label="Retry review" onClick={() => void act(false)}>Retry review</Button>}
    <p role="status" style={{ color: "var(--muted-foreground)", marginTop: 8 }}>
      {stopped ? "Messaging stopped" : feedback || (id && !messages.length && !readFailed && "No review messages yet.")}
      {readFailed && " Couldn’t refresh messages. Retrying…"}
    </p>
    {messages.length > 0 && <ol aria-label="Review messages" style={{ listStyle: "none", padding: 0 }}>
      {messages.map(({ id, from, to, state, text, inReplyTo }) => <li key={id} style={{ marginTop: 12, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        <strong>{names[from as keyof typeof names] ?? from} {inReplyTo ? "replied to" : "to"} {names[to as keyof typeof names] ?? to}</strong>
        <span style={{ color: "var(--muted-foreground)" }}> · {stateLabels[state]}</span>
        <p>{text}</p>
      </li>)}
    </ol>}
  </section>
}
