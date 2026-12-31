const initialized = new WeakSet()
const projectId = value => typeof value === "string" && /^grp_[a-zA-Z0-9_-]{1,128}$/.test(value)
export const chatId = value => typeof value === "string" && /^ses_[a-zA-Z0-9]{1,236}$/.test(value)

function refuse(status = 400, message = "Invalid project change.") {
  throw Object.assign(new Error(message), { status })
}

// Each member has a private chat cell. Assignments are independent of native
// directory, Computer selection and delegated-session parentage.
export function projectContext(storage, owner, session, headers) {
  if (headers.get("x-openwork-chat-projects") !== "1") return undefined
  return chatProjects(storage, owner).context(session)
}

export function chatProjects(storage, owner) {
  const run = (query, ...args) => storage.sql.exec(query, ...args)
  if (!initialized.has(storage)) {
    run("CREATE TABLE IF NOT EXISTS chat_projects (owner TEXT, id TEXT, label TEXT, position INTEGER, content TEXT, edited INTEGER, PRIMARY KEY(owner,id))")
    run("CREATE TABLE IF NOT EXISTS chat_filing (owner TEXT, session TEXT, project TEXT, PRIMARY KEY(owner,session))")
    run("CREATE TABLE IF NOT EXISTS chat_project_versions (owner TEXT PRIMARY KEY, seq INTEGER)")
    initialized.add(storage)
  }

  const revision = () => run("SELECT seq FROM chat_project_versions WHERE owner=?", owner).toArray()[0]?.seq ?? 0
  const groups = () => run("SELECT id,label FROM chat_projects WHERE owner=? ORDER BY position,id", owner).toArray().map(({ id, label }) => ({ id, label }))
  const read = () => ({
    state: { groups: groups(), assignments: Object.fromEntries(run("SELECT session,project FROM chat_filing WHERE owner=?", owner)
      .toArray().map(row => [row.session, row.project])) },
    updatedAt: revision(),
  })
  const instructions = id => {
    if (!projectId(id)) refuse()
    const row = run("SELECT content,edited FROM chat_projects WHERE owner=? AND id=?", owner, id).toArray()[0]
    if (!row) refuse(404, "This project no longer exists.")
    return { content: row.content ?? "", updatedAt: row.edited }
  }
  function context(session) {
    const link = session.metadata?.openworkSessionLink
    const inherited = !session.fork && link?.kind === "side" && link.owned === true && chatId(link.parentID)
    const row = run("SELECT p.content FROM chat_filing f JOIN chat_projects p ON p.owner=f.owner AND p.id=f.project WHERE f.owner=? AND f.session=?",
      owner, inherited ? link.parentID : session.id).toArray()[0]
    const text = row?.content?.trim()
    return text ? "## Project instructions\n\n" + text : undefined
  }

  function change({ action, id, label, sessionId, destination, ids, content, baseUpdatedAt }) {
    const current = groups()
    const exists = key => current.some(group => group.id === key)
    if (action === "assign") {
      if (!chatId(sessionId) || (id !== null && !exists(id))) refuse()
      if (id === null) run("DELETE FROM chat_filing WHERE owner=? AND session=?", owner, sessionId)
      else run("INSERT OR REPLACE INTO chat_filing(owner,session,project) VALUES (?,?,?)", owner, sessionId, id)
    } else if (action === "order") {
      if (!Array.isArray(ids) || ids.length !== current.length || new Set(ids).size !== ids.length || !ids.every(exists)) refuse()
      ids.forEach((key, index) => run("UPDATE chat_projects SET position=? WHERE owner=? AND id=?", index, owner, key))
    } else {
      if (!projectId(id)) refuse()
      if (action !== "create" && !exists(id)) refuse(404, "This project no longer exists.")
      if (action === "create" || action === "rename") {
        if (typeof label !== "string" || !label.trim() || label.length > 200) refuse()
        if (action === "create") {
          if (exists(id)) refuse(409, "This project already exists.")
          run("INSERT INTO chat_projects(owner,id,label,position) SELECT ?,?,?,coalesce(max(position),-1)+1 FROM chat_projects WHERE owner=?", owner, id, label.trim(), owner)
        } else run("UPDATE chat_projects SET label=? WHERE owner=? AND id=?", label.trim(), owner, id)
      } else if (action === "remove") {
        if (destination === null) run("DELETE FROM chat_filing WHERE owner=? AND project=?", owner, id)
        else {
          if (destination === id || !exists(destination)) refuse()
          run("UPDATE chat_filing SET project=? WHERE owner=? AND project=?", destination, owner, id)
        }
        run("DELETE FROM chat_projects WHERE owner=? AND id=?", owner, id)
      } else if (action === "save") {
        if (typeof content !== "string" || content.length > 50000) refuse()
        if (baseUpdatedAt !== instructions(id).updatedAt) refuse(409, "Project instructions changed. Reload before saving.")
        const updatedAt = Math.max(Date.now(), (baseUpdatedAt ?? 0) + 1)
        run("UPDATE chat_projects SET content=?,edited=? WHERE owner=? AND id=?", content, updatedAt, owner, id)
        return { content, updatedAt }
      } else refuse()
    }
    run("INSERT INTO chat_project_versions VALUES (?,1) ON CONFLICT(owner) DO UPDATE SET seq=seq+1", owner)
    return read()
  }
  return { read, revision, instructions, context, update: input => storage.transactionSync(() => change(input)) }
}
