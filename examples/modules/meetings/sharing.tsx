import { useState } from "react"
import { type Props, useAction } from "./notebook"
import { AppAccess } from "./app-access"

export function Access({ space, Button }: Props) {
  const [email, enter] = useState("")
  const [role, setRole] = useState<"viewer" | "participant" | "editor">("editor")
  const { busy, run, issue } = useAction()
  const [copied, copy] = useState("")
  const [selected, select] = useState("")
  if (!space.canShare) return null
  const editing = selected === "new" || space.guests.some(link => link.id === selected)
  return <details className="pad">
    <summary>Share meeting · {space.members.length} {space.members.length === 1 ? "member" : "members"}</summary>
    <div className="stack">
      {!editing && <>
        {space.members.map(member => <div className="line split" key={member.memberId}>
          <div className="line">{member.name}<span className="tag">{member.role}</span></div>
          {member.role !== "admin" && <Button label={"Remove " + member.name} disabled={busy}
            onClick={() => void run(() => space.revoke(member.memberId))}>Remove</Button>}
        </div>)}
        <p className="quiet">Enter a teammate’s email to add them or change their role.</p>
        <div className="line">
          <input type="email" maxLength={255} aria-label="Email" placeholder="Email address" disabled={busy}
            value={email} onChange={event => enter(event.target.value)} />
          <select aria-label="Access" value={role} disabled={busy} onChange={event => {
            const value = event.target.value
            if (value === "editor" || value === "participant" || value === "viewer") setRole(value)
          }}>
            <option value="editor">Editor · notes and agent</option>
            <option value="participant">Participant · ask agent</option>
            <option value="viewer">Viewer · read only</option>
          </select>
          <Button label="Share with member" disabled={busy || !email.trim()}
            onClick={() => void run(async () => { await space.share(email.trim(), role); enter("") })}>Share with member</Button>
        </div>
        {issue}
        {space.canInvite ? <div className="stack">
          <p className="quiet">Guest links show the meeting title and all current and future notes to one verified external email for seven days. Copy the link to share it.</p>
          <Button label="Create guest link" disabled={busy || !email.trim()} onClick={() => {
            if (window.confirm("Share all notes, including future edits, with " + email.trim() + " for seven days?")) {
              void run(async () => { await space.invite(email.trim(), "notes"); enter("") })
            }
          }}>Create guest link</Button>
        </div> : <p className="quiet">External links require an eligible organization admin to own the meeting and an organization policy that allows sharing.</p>}
        {space.guests.filter(link => !link.resources).map(link => <div className="line" key={link.id}>
          <span>{link.email} · expires {new Date(link.expiresAt).toLocaleDateString()}</span>
          <input aria-label="Guest link" readOnly value={link.url} onFocus={event => event.target.select()} />
          <Button label="Copy link" onClick={() => void run(async () => {
            await navigator.clipboard.writeText(link.url)
            copy(link.id)
          })}>{copied === link.id ? "Copied" : "Copy link"}</Button>
          <Button label="Revoke link" disabled={busy} onClick={() => void run(() => space.withdraw(link.id))}>Revoke link</Button>
        </div>)}
      </>}
      <AppAccess space={space} Button={Button} selected={selected} select={select} />
    </div>
  </details>
}
