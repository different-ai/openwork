import { useState } from "react"
import { GuestReview, useCollection, WorkspaceSharing, type Fields } from "openwork:workspace"
import { type Props, useAction } from "./notebook"
import { AppAccess } from "./app-access"

const text = (value: Fields): value is { text: string } => typeof value.text === "string"

export function Access({ space, Button, items }: Props) {
  const notes = useCollection(space, "notes", text)
  const tasks = useCollection(space, "tasks", text)
  const choices = [
    ...notes.rows.map(row => ({ id: row.id, label: "Note · " + row.data.text.slice(0, 80) })),
    ...tasks.rows.map(row => ({ id: row.id, label: "Action · " + row.data.text.slice(0, 80) })),
  ]
  const [email, enter] = useState("")
  const [reviewing, review] = useState(false)
  const { busy, run, issue } = useAction()
  const [copied, copy] = useState("")
  const [notice, notify] = useState("")
  const [selected, select] = useState("")
  if (!space.canShare) return null
  const editing = selected === "new" || space.guests.some(link => link.id === selected)
  return <details className="pad">
    <summary>Share meeting · {space.members.length} {space.members.length === 1 ? "member" : "members"}</summary>
    <div className="stack">
      {!editing && <>
        <WorkspaceSharing space={space} noun="meeting" items={choices} selected={items?.target?.recordId} />
        {issue}
        {space.canInvite ? <div className="stack pad">
          <h2>Read-only guest link</h2>
          <input type="email" aria-label="Guest email" placeholder="External email address" maxLength={255} disabled={busy || reviewing}
            value={email} onChange={event => enter(event.target.value)} />
          <p className="quiet">Guest links show the meeting title and all current and future notes to one verified external email for seven days. Copy the link to share it.</p>
          <GuestReview space={space} email={email} access="notes" disabled={busy} onPendingChange={review}
            onSaved={() => { enter(""); notify("Guest link ready. Copy it to share.") }} />
        </div> : <p className="quiet">External links require an eligible organization admin to own the meeting and an organization policy that allows sharing.</p>}
        {notice && <p role="status">{notice}</p>}
        {space.guests.filter(link => !link.resources).map(link => <div className="line" key={link.id}>
          <span>{link.email} · expires {new Date(link.expiresAt).toLocaleDateString()}</span>
          <input aria-label="Guest link" readOnly value={link.url} onFocus={event => event.target.select()} />
          <Button label="Copy link" onClick={() => void run(async () => {
            await navigator.clipboard.writeText(link.url)
            copy(link.id)
          })}>{copied === link.id ? "Copied" : "Copy link"}</Button>
          <Button label="Revoke link" disabled={busy} onClick={() => void run(async () => {
            notify("")
            await space.withdraw(link.id)
            notify("Guest link revoked.")
          })}>Revoke link</Button>
        </div>)}
      </>}
      <AppAccess space={space} Button={Button} selected={selected} select={select} />
    </div>
  </details>
}
