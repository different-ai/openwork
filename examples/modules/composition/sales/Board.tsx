import { useRef, useState, type FormEvent } from "react"
import type { PageProps } from "@openwork/ui/modules"
import { readBoard, submitVisit, visitIntent, type Board, type VisitIntent } from "./requests"
import styles from "./visits.css"

const errorText = (error: unknown) => error instanceof Error ? error.message : "Try loading visits again."

export function Visits({ call, Button, close, app }: PageProps) {
  const [board, setBoard] = useState<Board>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<VisitIntent>()
  const form = useRef<HTMLFormElement>(null)
  const active = useRef<AbortSignal | null>(null)
  const running = useRef(false)
  const field = app.id === "field"
  const locked = busy || !!pending
  const [attach] = useState(() => (_root: HTMLDivElement) => {
    const lifetime = new AbortController()
    active.current = lifetime.signal
    void call("sales.board@1", {}, lifetime.signal).then(data => {
      if (!lifetime.signal.aborted) setBoard(readBoard(data))
    }).catch(error => { if (!lifetime.signal.aborted) setError(errorText(error)) })
    return () => lifetime.abort()
  })
  async function run(intent?: VisitIntent, mode: "send" | "check" | "retry" = "send") {
    const signal = active.current
    if (!signal || signal.aborted || running.current || (pending && intent !== pending)) return
    running.current = true
    setError("")
    setBusy(true)
    try {
      if (!intent) {
        const report = await call("sales.board@1", {}, signal)
        if (!signal.aborted) setBoard(readBoard(report))
        return
      }
      const result = await submitVisit(call, intent, signal, mode)
      if (signal.aborted) return
      setBoard(result.board)
      if (result.confirmed || result.stale) {
        setPending(undefined)
        if (result.stale) setError("This visit changed. Review the latest report.")
        else if (intent.change.operation === "sales.log@1") form.current?.reset()
      } else {
        setPending(intent)
        setError("No confirmation yet. Refresh visits to check again or retry.")
      }
    } catch (error) {
      if (signal.aborted) return
      setPending(intent)
      setError(errorText(error))
    } finally {
      running.current = false
      if (!signal.aborted) setBusy(false)
    }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!board || locked) return
    const data = new FormData(event.currentTarget)
    const customer = String(data.get("customer") ?? "").trim()
    if (!customer) return setError("Enter a customer name.")
    void run(visitIntent(board.member, { operation: "sales.log@1", input: {
      customer, outcome: String(data.get("outcome")), note: String(data.get("note") ?? ""),
    } }))
  }
  const retryLabel = field ? "Retry save" : "Retry approval"
  return <div className="ow-visits" ref={attach}>
    <style>{styles}</style>
    <div className="ow-visit-bar">
      <span>{app.name} · {board?.member ?? (error ? "Visits unavailable" : "Loading visits")}</span>
      <Button label="Back to chat" onClick={close}>Back to chat</Button>
    </div>
    <h1>{field ? "Log a visit" : "Visit reports"}</h1>
    {field && <form ref={form} onSubmit={submit}>
      <label>Customer<input disabled={locked} name="customer" maxLength={140} required placeholder="Company or shop" /></label>
      <label>Outcome<select disabled={locked} name="outcome"><option>Follow up</option><option>Interested</option><option>Declined</option></select></label>
      <label className="wide">Visit note<textarea disabled={locked} name="note" rows={3} maxLength={800} placeholder="What should the team know?" /></label>
      <button disabled={locked || !board} type="submit">Save visit</button>
    </form>}
    <div className="ow-visit-bar">
      <h2>{board?.reviewer ? "Team visits" : "Your visits"} · {board?.rows.length ?? 0}</h2>
      <Button label="Refresh visits" disabled={busy || (!board && !error)} onClick={() => void run(pending, "check")}>Refresh</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {pending && <Button label={retryLabel} disabled={busy} onClick={() => void run(pending, "retry")}>{retryLabel}</Button>}
    {!field && board && !board.reviewer && <p className="muted">Only reviewers can approve visits.</p>}
    {board && !board.rows.length && <p className="muted">Reports saved in Field Sales will appear here.</p>}
    {board?.rows.map(({ key, revision, value }) => <article key={key}>
      <div className="ow-visit-bar"><h3>{value.customer}</h3><span>{value.status}</span></div>
      <p className="muted">{value.outcome} · {new Date(value.created).toLocaleString()}</p>
      <p>{value.note}</p>
      {!field && board.reviewer && value.status === "Submitted" && <Button label={"Approve " + value.customer}
        disabled={locked} onClick={() => void run(visitIntent(board.member, { operation: "sales.approve@1", input: { key, revision } }))}>Approve visit</Button>}
    </article>)}
  </div>
}
