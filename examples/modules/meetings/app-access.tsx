import { useState } from "react"
import { GuestReview, useCollection, type Fields, type GuestLink, type Invitation, type Rule } from "openwork:workspace"
import { useAction, type Props } from "./notebook"

const hasText = (value: Fields): value is { text: string } => typeof value.text === "string"
const levels = {
  hidden: "none", view: "viewer", edit: ["read", "update"], contribute: ["read", "create", "update"],
} as const
type Level = keyof typeof levels
const matching = (value: string) => Object.hasOwn(levels, value)
function label(access: Rule["access"]): Level {
  if (access === "none") return "hidden"
  if (typeof access === "string") return access === "editor" ? "contribute" : "view"
  return access.includes("create") ? "contribute" : access.includes("update") ? "edit" : "view"
}

function AccessForm({ space, Button, link, close }: Props & { link?: GuestLink; close(): void }) {
  const notes = useCollection(space, "notes", hasText)
  const tasks = useCollection(space, "tasks", hasText)
  const { issue, busy: saving, run } = useAction()
  const [reviewing, review] = useState(false)
  const busy = saving || reviewing
  const [email, enter] = useState(link?.email ?? "")
  const [team, internal] = useState(!space.canInviteToApp && !link)
  const [expiresIn, duration] = useState<Invitation["expiresIn"]>("7d")
  const [rules, select] = useState<readonly Rule[]>(link?.resources ?? [])
  const groups = [
    { title: "Notes", list: notes, singular: "Note" },
    { title: "Action items", list: tasks, singular: "Action item" },
  ]
  function level(path: readonly string[]) {
    const rule = rules.find(item => item.path.join("/") === path.join("/"))
    return rule && label(rule.access)
  }
  function pick(path: readonly string[], next: string) {
    const keep = rules.filter(item => item.path.join("/") !== path.join("/"))
    if (matching(next)) {
      const access = levels[next as Level]
      if (access !== "none" || path.length > 2) keep.push({ path, access })
    }
    select(keep)
  }
  const positive = rules.filter(rule => rule.access !== "none")
  const count = positive.length
  const broad = positive.some(rule => rule.path.length === 2)
  const custom = link?.resources?.some(rule => {
    const [kind, collection, id] = rule.path
    const group = groups.find(item => item.list.path[1] === collection)
    const preset = levels[label(rule.access)]
    return kind !== "data" || !group || rule.path.length > 3 ||
      (id && !group.list.rows.some(row => row.id === id)) || JSON.stringify(preset) !== JSON.stringify(rule.access)
  })
  const available = team || space.canInviteToApp
  const action = "Share selected items"
  return <div className="stack">
    {link && <strong>Change access for {link.email}</strong>}
    {custom && <p role="alert">This invitation has custom rules or items the form can’t show. Revoke and recreate it to change access here.</p>}
    {!link && <div className="line">
      <select aria-label="Invite as" disabled={busy} value={team ? "member" : "guest"}
        onChange={event => internal(event.target.value === "member")}>
        {space.canInviteToApp && <option value="guest">External guest</option>}
        <option value="member">Teammate</option>
      </select>
      <input type="email" aria-label="Invite email" maxLength={255} placeholder="Email address" value={email} disabled={busy}
        onChange={event => enter(event.target.value)} />
      {!team && <select aria-label="Invite expires" value={expiresIn} disabled={busy}
        onChange={event => duration(event.target.value === "30d" ? "30d" : event.target.value === "1d" ? "1d" : "7d")}>
        <option value="1d">1 day</option><option value="7d">7 days</option><option value="30d">30 days</option>
      </select>}
    </div>}
    {!custom && groups.map(({ title, list, singular }) => <section className="stack" key={title}>
      <div className="permission">
        <strong>{title}</strong>
        <select aria-label={title + " default"} disabled={busy} value={level(list.path) ?? "hidden"}
          onChange={event => pick(list.path, event.target.value)}>
          <option value="hidden">Private by default</option>
          <option value="view">View all</option><option value="edit">Edit all</option>
          {title === "Notes" && <option value="contribute">Edit and add notes</option>}
        </select>
      </div>
      {list.rows.some(row => row.origin === "agent") && <p className="quiet">
        To share an assistant’s work without its source notes, choose View or Edit on that item.
      </p>}
      {list.rows.map((row, index) => <div className="permission" key={row.id}>
        <span className="single" title={row.data.text}>{row.data.text}</span>
        <select aria-label={singular + " " + (index + 1) + " access"} disabled={busy} value={level(row.path) ?? ""}
          onChange={event => pick(row.path, event.target.value)}>
          <option value="">{({ hidden: "Private", view: "View", edit: "Edit", contribute: "Edit" } as const)[level(list.path) ?? "hidden"]} (default)</option>
          <option value="hidden">Private</option>
          <option value="view">View</option><option value="edit">Edit</option>
        </select>
      </div>)}
    </section>)}
    {!custom && <p className="quiet">The meeting title and every field of each selected item will be visible, including later edits.
      {broad ? " Collection defaults include new items." : " Only the selection and its nested items are shared."}
      {team ? " This replaces their current meeting access." : !link && " Guests stay outside the organization. Send the link after creating it."}</p>}
    {issue}
    {!team && <GuestReview space={space} email={email} linkId={link?.id} access={{ resources: rules, expiresIn }}
      disabled={busy || custom || !available || !count || rules.length > 64} onPendingChange={review} onSaved={close} />}
    <div className="line">
      {team && <Button label={action} disabled={busy || custom || !available || !email.trim() || !count || rules.length > 64} onClick={() => {
        if (!window.confirm(action + " for " + email.trim() + "? They’ll see the title and all fields of allowed items." +
          (broad ? " Collection defaults include new items." : " Only the selection and its nested items are shared."))) return
        void run(async () => {
          await space.share(email.trim(), { resources: rules })
          close()
        })
      }}>{action}</Button>}
      <Button label="Cancel access changes" disabled={busy} onClick={close}>Cancel</Button>
      {rules.length > 64 && <span role="alert">Use up to 64 access rules.</span>}
    </div>
  </div>
}

export function AppAccess({ space, Button, selected, select }: Props & { selected: string; select(value: string): void }) {
  const [copied, copy] = useState("")
  const { busy, issue, run } = useAction()
  const links = space.guests.filter(link => !!link.resources)
  const active = links.find(link => link.id === selected)
  const open = !!active || selected === "new"
  const invite = space.canInviteToApp ? "Invite to app" : "Share selected items"
  return <section className={open ? "stack" : "stack pad"}>
    <div className="line split">
      <h2>{space.canInviteToApp ? "App invitations" : "Selected items"}</h2>
      {!open && <Button label={invite} onClick={() => select("new")}>{invite}</Button>}
    </div>
    {!open && !links.length && <p className="quiet">Give someone access to selected notes or action items in Meetings.</p>}
    {!open && links.map(link => <div className="stack" key={link.id}>
      <div className="line split">
        <div><strong>{link.email}</strong><div className="quiet">Expires {new Date(link.expiresAt).toLocaleDateString()}</div></div>
        <div className="line">
          <Button label="Change guest access" disabled={busy || !space.canInviteToApp} onClick={() => select(link.id)}>Change access</Button>
          <Button label="Revoke app invite" disabled={busy} onClick={() => void run(() => space.withdraw(link.id))}>Revoke</Button>
        </div>
      </div>
      <div className="line">
        <input aria-label="App invitation link" readOnly value={link.url} onFocus={event => event.target.select()} />
        <Button label="Copy app link" disabled={busy} onClick={() => void run(async () => {
          await navigator.clipboard.writeText(link.url)
          copy(link.id)
        })}>{copied === link.id ? "Copied" : "Copy link"}</Button>
        <a href={"mailto:" + encodeURIComponent(link.email) + "?subject=Meetings%20invitation&body=" +
          encodeURIComponent("Open Meetings with this email address. You can use the shared items without joining our organization.\n\n" + link.url)}>
          Email draft
        </a>
      </div>
    </div>)}
    {issue}
    {open && <AccessForm key={selected} space={space} Button={Button} link={active} close={() => select("")} />}
  </section>
}
