import { useState, type FormEvent } from "react"
import type { PageProps } from "@openwork/ui/modules"
import styles from "./visits.css"

type Visit = { key: string; revision: number; value: { customer: string; outcome: string; note: string; status: string; created: number } }
type Board = { member: string; reviewer: boolean; rows: Visit[] }
function readBoard(value: unknown): Board {
  if (!value || typeof value !== "object" || !("member" in value) || typeof value.member !== "string" ||
    !("reviewer" in value) || typeof value.reviewer !== "boolean" || !("rows" in value) || !Array.isArray(value.rows)) {
    throw new Error("The sales service returned an unreadable report.")
  }
  const rows: Visit[] = value.rows.map(({ key, revision, value }) => {
    if (typeof key !== "string" || !Number.isSafeInteger(revision) || !Number.isFinite(value?.created) ||
      ![value.customer, value.outcome, value.note, value.status].every(text => typeof text === "string")) {
      throw new Error("A visit could not be read. Refresh the board.")
    }
    return { key, revision, value }
  })
  return { member: value.member, reviewer: value.reviewer, rows }
}
const errorText = (error: unknown) => error instanceof Error ? error.message : "Try loading visits again."

export function Visits({ call, Button, close, app }: PageProps) {
  const [board, setBoard] = useState<Board>()
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const field = app.id === "field"
  const [attach] = useState(() => (_root: HTMLDivElement) => {
    const lifetime = new AbortController()
    void call("sales.board@1", {}, lifetime.signal).then(data => {
      if (!lifetime.signal.aborted) setBoard(readBoard(data))
    }).catch(error => { if (!lifetime.signal.aborted) setError(errorText(error)) })
    return () => lifetime.abort()
  })
  async function run(operation?: string, input?: unknown, reset?: () => void) {
    if (busy) return
    setError("")
    setBusy(true)
    try {
      if (operation) await call(operation, input)
      reset?.()
      setBoard(readBoard(await call("sales.board@1")))
    } catch (error) { setError(errorText(error)) }
    finally { setBusy(false) }
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    void run("sales.log@1", Object.fromEntries(new FormData(form)), () => form.reset())
  }
  return <div className="ow-visits" ref={attach}>
    <style>{styles}</style>
    <div className="ow-visit-bar">
      <span>{app.name} · {board?.member ?? (error ? "Visits unavailable" : "Loading visits")}</span>
      <Button label="Back to chat" onClick={close}>Back to chat</Button>
    </div>
    <h1>{field ? "Log a visit" : "Visit reports"}</h1>
    {field && <form onSubmit={submit}>
      <label>Customer<input name="customer" maxLength={140} required placeholder="Company or shop" /></label>
      <label>Outcome<select name="outcome"><option>Follow up</option><option>Interested</option><option>Declined</option></select></label>
      <label className="wide">Visit note<textarea name="note" rows={3} maxLength={800} placeholder="What should the team know?" /></label>
      <button disabled={busy || !board} type="submit">Save visit</button>
    </form>}
    <div className="ow-visit-bar">
      <h2>{board?.reviewer ? "Team visits" : "Your visits"} · {board?.rows.length ?? 0}</h2>
      <Button label="Refresh visits" disabled={busy} onClick={() => void run()}>Refresh</Button>
    </div>
    {error && <p role="alert">{error}</p>}
    {!field && board && !board.reviewer && <p className="muted">Only reviewers can approve visits.</p>}
    {board && !board.rows.length && <p className="muted">Reports saved in Field Sales will appear here.</p>}
    {board?.rows.map(({ key, revision, value }) => <article key={key}>
      <div className="ow-visit-bar"><h3>{value.customer}</h3><span>{value.status}</span></div>
      <p className="muted">{value.outcome} · {new Date(value.created).toLocaleString()}</p>
      <p>{value.note}</p>
      {!field && board.reviewer && value.status === "Submitted" && <Button label={"Approve " + value.customer}
        disabled={busy} onClick={() => void run("sales.approve@1", { key, revision })}>Approve visit</Button>}
    </article>)}
  </div>
}
