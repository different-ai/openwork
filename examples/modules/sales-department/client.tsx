import { useCallback, useEffect, useState } from "react"
import type {
  ClientExports,
  ExtensionSessionAgent,
  ExtensionSessionComputer,
  ExtensionSessionState,
  PageProps,
} from "@openwork/ui/modules"

const roster = [
  {
    id: "pip",
    name: "Pip",
    role: "Sales Lead",
    summary: "Coordinates goals, prioritizes pipeline, preps executive calls and reviews outreach.",
    keywords: ["goal", "plan", "priority", "pipeline", "call", "prep", "review", "lead", "coordinate", "strategy"],
    starterPrompt: "You are Pip, my Sales Lead. Help me prioritize pipeline, coordinate teammates (Moss for research, Nova for outbound, Kit for deal ops), and prep executive calls.",
  },
  {
    id: "moss",
    name: "Moss",
    role: "Account Research",
    summary: "Researches target accounts, buyers, triggers, pricing and competitors.",
    keywords: ["research", "account", "buyer", "competitor", "pricing", "news", "linkedin", "trigger", "company", "intel"],
    starterPrompt: "You are Moss, my Account Researcher. Research target enterprise accounts, buyers, org structure, pricing and buying triggers with concise sourced notes.",
  },
  {
    id: "nova",
    name: "Nova",
    role: "Outbound & Follow-up",
    summary: "Drafts concise cold emails, LinkedIn notes and follow-ups.",
    keywords: ["email", "outreach", "cold", "draft", "followup", "follow-up", "linkedin", "message", "note", "reply", "warmup"],
    starterPrompt: "You are Nova, my Outbound & Follow-up specialist. Draft crisp 3-4 sentence cold emails, LinkedIn notes, and deal follow-ups without fluff.",
  },
  {
    id: "kit",
    name: "Kit",
    role: "Deal Desk & Ops",
    summary: "Tracks open loops, quotes, procurement questions and CRM hygiene.",
    keywords: ["quote", "pricing", "pilot", "contract", "procurement", "security", "crm", "notion", "deal", "stuck", "ops"],
    starterPrompt: "You are Kit, my Deal Desk & Ops specialist. Track open loops, prepare pilot scopes and quotes, answer procurement questions, and keep CRM records clean.",
  },
] as const

type Specialist = typeof roster[number]
type SpecialistId = Specialist["id"]
type DepartmentGoal = { id: string; title: string; ownerId: SpecialistId; status: "active" | "done"; createdAt: number }
type HandoffNote = { id: string; who: string; text: string; createdAt: number }

const statusLabels = { idle: "Idle", working: "Working", needs_input: "Needs input", error: "Error" } as const
const statuses = ["working", "needs_input", "idle", "error"] as const
const rowStyle = { display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 } as const
const fieldStyle = { border: "1px solid var(--border)", borderRadius: "var(--radius)", background: "var(--background)", color: "inherit", padding: "6px 10px" } as const
const pillStyle = { background: "var(--muted)", borderRadius: "var(--radius)", padding: "2px 8px", fontSize: "var(--text-sm)", fontWeight: 500 } as const

function readStorage(key: string) {
  try { return localStorage.getItem(key) }
  catch { return null }
}

function writeStorage(key: string, value: string) {
  try { localStorage.setItem(key, value) }
  catch {}
}

function parseJson<T>(raw: string | null, fallback: T): T {
  if (!raw) return fallback
  try { return JSON.parse(raw) as T }
  catch { return fallback }
}

function inferSpecialists(message: string): Specialist[] {
  const lower = message.toLowerCase()
  const named = roster.filter(member => new RegExp(`(?:^|[^a-z0-9_])@?${member.name.toLowerCase()}(?:$|[^a-z0-9_])`).test(lower))
  if (named.length > 0) return named
  if (/@(?:everyone|all)\b/i.test(lower)) return [...roster]
  let best: Specialist = roster[0]
  let bestScore = 0
  for (const member of roster) {
    const score = member.keywords.reduce((sum, word) => sum + (lower.includes(word) ? 1 : 0), 0)
    if (score > bestScore) {
      best = member
      bestScore = score
    }
  }
  return [best]
}

function isGoalRequest(message: string) {
  return /^(?:goal|assign\s+goal|mission)\s*[:\-]/i.test(message.trim())
}

function cleanGoalTitle(message: string) {
  return message.trim().replace(/^(?:goal|assign\s+goal|mission)\s*[:\-]\s*/i, "").trim()
}

function TeammateCard({
  specialist,
  sessions,
  Button,
  chatRef,
  state,
  computerId,
  agents,
  linkedAgentId,
  onLinkAgent,
  rememberChat,
  reportState,
  onNote,
}: Pick<PageProps, "sessions" | "Button"> & {
  specialist: Specialist
  chatRef?: string
  state?: ExtensionSessionState
  computerId: string
  agents: ExtensionSessionAgent[]
  linkedAgentId: string
  onLinkAgent(id: SpecialistId, agentId: string): void
  rememberChat(id: SpecialistId, ref: string): void
  reportState(id: SpecialistId, state: ExtensionSessionState | undefined): void
  onNote(who: string, text: string): void
}) {
  const [opening, setOpening] = useState(false)
  const [sending, setSending] = useState(false)
  const [stopping, setStopping] = useState(false)
  const [asking, setAsking] = useState(false)
  const [draft, setDraft] = useState("")
  const [feedback, setFeedback] = useState("")
  const [reply, setReply] = useState("")

  const linkedAgent = agents.find(agent => agent.id === linkedAgentId)

  useEffect(() => {
    if (!sessions || !chatRef) return
    return sessions.subscribe(chatRef, next => {
      reportState(specialist.id, next)
    }, {
      onError: () => reportState(specialist.id, undefined),
    })
  }, [sessions, chatRef, specialist.id, reportState])

  async function openOrStart() {
    if (!sessions || opening) return
    setOpening(true)
    setFeedback("")
    try {
      if (chatRef) {
        await sessions.open(chatRef)
        return
      }
      const { ref } = await sessions.create({
        requestId: `sales:${specialist.id}`,
        title: `${specialist.name} · ${specialist.role}`,
        prompt: specialist.starterPrompt,
        ...(computerId ? { computerId } : {}),
      })
      rememberChat(specialist.id, ref)
      await sessions.open(ref)
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t open chat.")
    } finally { setOpening(false) }
  }

  async function sendToChat() {
    const text = draft.trim()
    if (!sessions || !text) return
    if (linkedAgent && !chatRef) {
      await askLinkedAgent(text)
      return
    }
    if (!chatRef || sending) return
    setSending(true)
    setFeedback("")
    try {
      const delivery = state?.status === "working" ? "queue" as const : undefined
      const result = await sessions.send(chatRef, { prompt: text, ...(delivery ? { delivery } : {}) })
      setDraft("")
      setFeedback(result.queued ? "Queued for next turn." : "Sent.")
      onNote(specialist.name, text)
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t send message.")
    } finally { setSending(false) }
  }

  async function askLinkedAgent(text: string) {
    if (!sessions || !linkedAgent || asking) return
    setAsking(true)
    setFeedback("")
    try {
      const result = await sessions.ask(linkedAgent.id, { message: text })
      setDraft("")
      if (result.reply) {
        setReply(result.reply)
        onNote(linkedAgent.name, result.reply)
      } else if (result.status === "running") {
        setFeedback(`${linkedAgent.name} is working on it.`)
      } else if (result.error) {
        setFeedback(result.error)
      }
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t reach agent.")
    } finally { setAsking(false) }
  }

  async function stopChat() {
    if (!sessions || !chatRef || stopping) return
    setStopping(true)
    setFeedback("")
    try {
      const { stopped } = await sessions.stop(chatRef)
      setFeedback(stopped ? "Stopped." : "Nothing active to stop.")
    } catch (cause) {
      setFeedback(cause instanceof Error ? cause.message : "Couldn’t stop chat.")
    } finally { setStopping(false) }
  }

  const primaryLabel = chatRef ? "Open chat" : "Start chat"
  return <section style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 16 }}>
    <div style={{ ...rowStyle, justifyContent: "space-between" }}>
      <div style={rowStyle}>
        <strong style={{ fontSize: 16 }}>{specialist.name}</strong>
        <span style={{ color: "var(--muted-foreground)" }}>{specialist.role}</span>
      </div>
      {state && <span role="status" data-status={state.status} style={pillStyle}>{statusLabels[state.status]}</span>}
    </div>
    <p style={{ marginBlock: 8, color: "var(--muted-foreground)" }}>{linkedAgent?.summary || specialist.summary}</p>
    {linkedAgent && linkedAgent.slackChannels.length > 0 && <div style={{ ...rowStyle, marginBottom: 8 }}>
      <span style={{ fontSize: "var(--text-sm)", color: "var(--muted-foreground)" }}>Slack:</span>
      {linkedAgent.slackChannels.map(channel => <span key={channel} style={pillStyle}>{channel}</span>)}
    </div>}
    {agents.length > 0 && <label style={{ ...rowStyle, marginBottom: 10, fontSize: "var(--text-sm)" }}>
      Agent
      <select aria-label={`Agent for ${specialist.name}`} value={linkedAgentId}
        onChange={event => onLinkAgent(specialist.id, event.currentTarget.value)} style={fieldStyle}>
        <option value="">Cloud chat only</option>
        {agents.map(agent => <option key={agent.id} value={agent.id}>
          {agent.name}{agent.paused ? " (paused)" : ""}
        </option>)}
      </select>
    </label>}
    <div style={rowStyle}>
      <Button label={`${primaryLabel}: ${specialist.name}`} disabled={!sessions || opening} onClick={() => void openOrStart()}>{primaryLabel}</Button>
      {chatRef && <Button compact label={`Stop: ${specialist.name}`} disabled={!sessions || stopping} onClick={() => void stopChat()}>Stop</Button>}
      {state?.latestStep && <span style={{ color: "var(--muted-foreground)", fontSize: "var(--text-sm)" }}>{state.latestStep}</span>}
    </div>
    {(chatRef || linkedAgent) && <div style={{ ...rowStyle, marginTop: 10 }}>
      <input
        aria-label={`Message ${specialist.name}`}
        placeholder={linkedAgent ? `Talk to ${linkedAgent.name}…` : `Tell ${specialist.name} what to do…`}
        value={draft}
        disabled={!sessions || sending || asking}
        onChange={event => {
          setDraft(event.currentTarget.value)
          if (feedback) setFeedback("")
        }}
        onKeyDown={event => {
          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void sendToChat()
          }
        }}
        style={{ ...fieldStyle, flex: "1 1 180px", minWidth: 0 }}
      />
      {chatRef && <Button compact label={`Send to ${specialist.name}`} disabled={!sessions || sending || !draft.trim()} onClick={() => void sendToChat()}>Send</Button>}
      {linkedAgent && <Button compact label={`Ask ${linkedAgent.name}`} disabled={!sessions || asking || !draft.trim()} onClick={() => void askLinkedAgent(draft.trim())}>Ask agent</Button>}
    </div>}
    {reply && <p style={{ marginTop: 10, padding: 10, background: "var(--muted)", borderRadius: "var(--radius)", whiteSpace: "pre-wrap" }}>{reply}</p>}
    {feedback && <p role="status" style={{ marginTop: 8 }}>{feedback}</p>}
  </section>
}

function Department({ sessions, Button }: Pick<PageProps, "sessions" | "Button">) {
  const scope = sessions?.storageKey ?? "local"
  const [refs, setRefs] = useState<Partial<Record<SpecialistId, string>>>(() => {
    const saved: Partial<Record<SpecialistId, string>> = {}
    for (const member of roster) {
      const ref = readStorage(`sales-dept:${scope}:ref:${member.id}`)
      if (ref) saved[member.id] = ref
    }
    return saved
  })
  const [links, setLinks] = useState<Partial<Record<SpecialistId, string>>>(() =>
    parseJson(readStorage(`sales-dept:${scope}:agents`), {}),
  )
  const [goals, setGoals] = useState<DepartmentGoal[]>(() =>
    parseJson(readStorage(`sales-dept:${scope}:goals`), []),
  )
  const [notes, setNotes] = useState<HandoffNote[]>([])
  const [states, setStates] = useState<Partial<Record<SpecialistId, ExtensionSessionState>>>({})
  const [agents, setAgents] = useState<ExtensionSessionAgent[]>([])
  const [computers, setComputers] = useState<ExtensionSessionComputer[]>([])
  const [computerId, setComputerId] = useState("")
  const [command, setCommand] = useState("")
  const [commandAsGoal, setCommandAsGoal] = useState(false)
  const [routing, setRouting] = useState(false)
  const [notice, setNotice] = useState("")

  const rememberChat = useCallback((id: SpecialistId, ref: string) => {
    writeStorage(`sales-dept:${scope}:ref:${id}`, ref)
    setRefs(current => current[id] === ref ? current : { ...current, [id]: ref })
  }, [scope])

  const reportState = useCallback((id: SpecialistId, state: ExtensionSessionState | undefined) => {
    setStates(current => ({ ...current, [id]: state }))
  }, [])

  const addNote = useCallback((who: string, text: string) => {
    setNotes(current => [{ id: `${Date.now()}-${Math.random()}`, who, text: text.slice(0, 240), createdAt: Date.now() }, ...current].slice(0, 8))
  }, [])

  const saveGoals = useCallback((next: DepartmentGoal[]) => {
    setGoals(next)
    writeStorage(`sales-dept:${scope}:goals`, JSON.stringify(next))
  }, [scope])

  const linkAgent = useCallback((id: SpecialistId, agentId: string) => {
    setLinks(current => {
      const next = { ...current, [id]: agentId || undefined }
      writeStorage(`sales-dept:${scope}:agents`, JSON.stringify(next))
      return next
    })
  }, [scope])

  useEffect(() => {
    if (!sessions) return
    const controller = new AbortController()
    for (const member of roster) {
      if (refs[member.id]) continue
      void sessions.find(`sales:${member.id}`, { signal: controller.signal }).then(found => {
        if (!controller.signal.aborted && found?.ref) rememberChat(member.id, found.ref)
      }).catch(() => {})
    }
    void sessions.computers({ signal: controller.signal }).then(next => {
      if (!controller.signal.aborted) setComputers(next)
    }).catch(() => {})
    void sessions.agents({ signal: controller.signal }).then(next => {
      if (controller.signal.aborted) return
      setAgents(next)
      setLinks(current => {
        const updated = { ...current }
        let changed = false
        for (const member of roster) {
          if (updated[member.id]) continue
          const match = next.find(agent => agent.name.toLowerCase().includes(member.name.toLowerCase()))
          if (match) {
            updated[member.id] = match.id
            changed = true
          }
        }
        if (changed) writeStorage(`sales-dept:${scope}:agents`, JSON.stringify(updated))
        return changed ? updated : current
      })
    }).catch(() => {})
    return () => controller.abort()
  }, [sessions, rememberChat, scope])

  async function submitDepartmentCommand() {
    const raw = command.trim()
    if (!sessions || !raw || routing) return
    setRouting(true)
    setNotice("")
    try {
      const goalMode = commandAsGoal || isGoalRequest(raw)
      const targets = goalMode ? [roster[0]] : inferSpecialists(raw)
      const text = goalMode ? cleanGoalTitle(raw) : raw
      if (goalMode) {
        const created: DepartmentGoal = { id: `goal-${Date.now()}`, title: text, ownerId: targets[0].id, status: "active", createdAt: Date.now() }
        saveGoals([created, ...goals])
      }
      const prompt = goalMode
        ? `New Sales Department goal: ${text}\nCoordinate the team (Moss for account research, Nova for outbound & follow-ups, Kit for deal desk & quotes). Use ask_agent if another agent should handle part of this, and tell me the plan plus what needs my call.`
        : raw
      const delivered: string[] = []
      for (const member of targets) {
        const linkedId = links[member.id]
        const chatRef = refs[member.id]
        if (linkedId) {
          const result = await sessions.ask(linkedId, { message: prompt })
          delivered.push(result.agentName)
          if (result.reply) addNote(result.agentName, result.reply)
        } else if (chatRef) {
          const delivery = states[member.id]?.status === "working" ? "queue" as const : undefined
          await sessions.send(chatRef, { prompt, ...(delivery ? { delivery } : {}) })
          delivered.push(member.name)
          addNote(member.name, prompt)
        } else {
          const { ref } = await sessions.create({
            requestId: `sales:${member.id}`,
            title: `${member.name} · ${member.role}`,
            prompt: `${member.starterPrompt}\n\nFirst request: ${prompt}`,
            ...(computerId ? { computerId } : {}),
          })
          rememberChat(member.id, ref)
          delivered.push(member.name)
          addNote(member.name, prompt)
        }
      }
      setCommand("")
      setCommandAsGoal(false)
      setNotice(goalMode ? `Goal assigned to ${delivered.join(", ")}.` : `Routed to ${delivered.join(", ")}.`)
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : "Couldn’t route that request.")
    } finally { setRouting(false) }
  }

  const activeGoals = goals.filter(goal => goal.status === "active")
  const counts = statuses.flatMap(status => {
    const count = roster.filter(member => states[member.id]?.status === status).length
    return count ? [`${count} ${statusLabels[status].toLowerCase()}`] : []
  })

  return <div style={{ display: "grid", gap: 20 }}>
    <header style={{ ...rowStyle, justifyContent: "space-between" }}>
      <div>
        <h1 style={{ fontSize: 22, fontWeight: 600 }}>Sales Department</h1>
        <p style={{ color: "var(--muted-foreground)" }}>Talk naturally to your team, assign goals, or put the same agents into one Slack channel.</p>
      </div>
      <div style={rowStyle}>
        <span role="status" style={pillStyle}>{counts.length ? counts.join(" · ") : `${agents.length} agents linked`}</span>
        {computers.length > 0 && <select aria-label="Department computer" value={computerId}
          onChange={event => setComputerId(event.currentTarget.value)} style={fieldStyle}>
          <option value="">Cloud (default)</option>
          {computers.map(computer => <option key={computer.id} value={computer.id} disabled={!computer.online && !computer.startsWhenNeeded}>
            {computer.label}{!computer.online && !computer.startsWhenNeeded && " (offline)"}
          </option>)}
        </select>}
      </div>
    </header>

    {!sessions && <p>Install this extension in OpenWork to connect Cloud chats and Personal Agents.</p>}

    <section style={{ border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: 16 }}>
      <div style={{ ...rowStyle, marginBottom: 8 }}>
        <input
          aria-label="Talk to your Sales Department"
          placeholder="Talk naturally… e.g. “Goal: prep Q1 fintech push” or “@Moss research Acme pricing”"
          value={command}
          disabled={!sessions || routing}
          onChange={event => setCommand(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submitDepartmentCommand()
            }
          }}
          style={{ ...fieldStyle, flex: "1 1 280px", minWidth: 0 }}
        />
        <label style={{ ...rowStyle, fontSize: "var(--text-sm)" }}>
          <input type="checkbox" checked={commandAsGoal} onChange={event => setCommandAsGoal(event.currentTarget.checked)} />
          Goal
        </label>
        <Button label="Send to department" disabled={!sessions || routing || !command.trim()} onClick={() => void submitDepartmentCommand()}>Send</Button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </section>

    {goals.length > 0 && <section style={{ display: "grid", gap: 8 }}>
      <div style={{ ...rowStyle, justifyContent: "space-between" }}>
        <strong>Goals ({activeGoals.length} active)</strong>
      </div>
      {goals.map(goal => <div key={goal.id} style={{ ...rowStyle, justifyContent: "space-between", border: "1px solid var(--border)", borderRadius: "var(--radius)", padding: "8px 12px" }}>
        <span style={{ textDecoration: goal.status === "done" ? "line-through" : "none" }}>{goal.title}</span>
        <div style={rowStyle}>
          <Button compact label={`Toggle goal: ${goal.title}`} onClick={() => saveGoals(goals.map(item => item.id === goal.id ? { ...item, status: item.status === "done" ? "active" : "done" } : item))}>
            {goal.status === "done" ? "Reopen" : "Done"}
          </Button>
          <Button compact label={`Remove goal: ${goal.title}`} onClick={() => saveGoals(goals.filter(item => item.id !== goal.id))}>Remove</Button>
        </div>
      </div>)}
    </section>}

    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: 14 }}>
      {roster.map(specialist => <TeammateCard
        key={specialist.id}
        specialist={specialist}
        sessions={sessions}
        Button={Button}
        chatRef={refs[specialist.id]}
        state={states[specialist.id]}
        computerId={computerId}
        agents={agents}
        linkedAgentId={links[specialist.id] ?? ""}
        onLinkAgent={linkAgent}
        rememberChat={rememberChat}
        reportState={reportState}
        onNote={addNote}
      />)}
    </div>

    {notes.length > 0 && <section style={{ borderTop: "1px solid var(--border)", paddingTop: 14 }}>
      <strong>Recent department activity</strong>
      <ul style={{ marginTop: 8, display: "grid", gap: 6, listStyle: "none", padding: 0 }}>
        {notes.map(note => <li key={note.id} style={{ fontSize: "var(--text-sm)" }}>
          <strong>{note.who}:</strong> {note.text}
        </li>)}
      </ul>
    </section>}
  </div>
}

function SalesDepartmentPage({ sessions, Button }: PageProps) {
  return <article style={{ maxWidth: 960, margin: "auto", padding: 32 }}>
    <Department key={sessions?.storageKey} sessions={sessions} Button={Button} />
  </article>
}

export const sidebar = { top: { label: "Sales Department", href: "@sales", icon: "notebook" } } satisfies ClientExports["sidebar"]
export const content = { "@sales": { label: "Sales Department", render: SalesDepartmentPage } } satisfies ClientExports["content"]
