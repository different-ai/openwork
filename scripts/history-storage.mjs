import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { openworkConfigDir } from "../packages/paths/index.mjs";

export function inspectHistory(path, retentionDays) {
  if (!Number.isSafeInteger(retentionDays) || retentionDays < 1) throw new Error("Choose a positive whole number of days.");
  if (!existsSync(path)) return;
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const page = db.prepare("PRAGMA page_size").get().page_size;
    const free = db.prepare("PRAGMA freelist_count").get().freelist_count;
    const bytes = statSync(path).size + (statSync(path + "-wal", { throwIfNoEntry: false })?.size ?? 0);
    const stats = { bytes, reusableBytes: page * free };
    if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='session_v2'").get()) return stats;
    const cutoff = Date.now() - retentionDays * 86400000;
    const candidates = db.prepare(`
      WITH linked(id) AS (
        SELECT parent_id FROM session_v2 WHERE parent_id IS NOT NULL
        UNION SELECT fork_session_id FROM session_v2 WHERE fork_session_id IS NOT NULL
      )
      SELECT id, directory, time_archived, time_updated FROM session_v2 s
      WHERE time_archived > 0 AND time_archived < ? AND time_updated < ?
        AND directory IS NOT NULL AND parent_id IS NULL AND fork_session_id IS NULL AND share_url IS NULL
        AND time_suspended IS NULL AND time_compacting IS NULL
        AND time_idle >= coalesce(time_busy, 0)
        AND id NOT IN (SELECT id FROM linked)
        AND NOT EXISTS (SELECT 1 FROM session_inbox WHERE session_id = s.id)
        AND NOT EXISTS (SELECT 1 FROM job WHERE session_id = s.id OR child_session_id = s.id)
      ORDER BY time_archived, id
    `).all(cutoff, cutoff);
    return { ...stats, candidates };
  } finally {
    db.close();
  }
}

export async function deleteArchived(candidate, workspace, env = process.env) {
  const base = URL.parse(env.OPENWORK_SERVER_URL ?? "");
  const token = env.OPENWORK_SERVER_TOKEN;
  if (!base || base.protocol !== "http:" || !["127.0.0.1", "[::1]"].includes(base.hostname)
    || base.username || base.password || !token || !/^ws_[\w-]+$/.test(workspace ?? "")) {
    throw new Error("Use a local OPENWORK_SERVER_URL, OPENWORK_SERVER_TOKEN and --workspace ws_…");
  }
  if (!/^ses_[a-zA-Z0-9]+$/.test(candidate.id)) throw new Error("Invalid conversation ID.");
  const request = async (path, method = "GET") => {
    const url = new URL(`/workspace/${workspace}/opencode2/api/${path}`, base);
    const response = await fetch(url, { method, redirect: "error", headers: { authorization: "Bearer " + token }, signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(`Local OpenWork returned HTTP ${response.status}.`);
    if (method === "DELETE") return response.body?.cancel();
    const body = await response.json();
    return body.data ?? body;
  };
  const path = "session/" + candidate.id;
  const shells = await request("shell");
  if (!Array.isArray(shells) || shells.some(s => s.status === "running" && s.metadata?.sessionID === candidate.id)) {
    throw new Error("Cannot confirm the conversation has no running commands.");
  }
  const session = await request(path);
  if (!candidate.directory || session.location?.directory !== candidate.directory
    || session.id !== candidate.id || session.time?.archived !== candidate.time_archived
    || session.time.updated !== candidate.time_updated || !(session.time.idle >= (session.time.busy ?? 0))
    || session.parentID || session.share || session.time.suspended || session.time.compacting) {
    throw new Error("Conversation changed or is still active. Review the list again.");
  }
  await request(path, "DELETE");
}

async function main() {
  const { values } = parseArgs({ options: {
    days: { type: "string", default: "90" }, list: { type: "boolean" },
    workspace: { type: "string" }, "delete-archived": { type: "string" },
  } });
  const paths = new Set([
    join(openworkConfigDir(), "opencode-v2/state/opencode.db"),
    process.env.OPENCODE_DB || join(process.env.XDG_DATA_HOME || join(homedir(), ".local/share"), "opencode/opencode.db"),
  ]);
  const candidates = [];
  for (const path of paths) {
    const stats = inspectHistory(path, Number(values.days));
    if (!stats) continue;
    const mib = bytes => (bytes / 2 ** 20).toFixed(1);
    console.log(`${path}\n  ${mib(stats.bytes)} MiB on disk, ${mib(stats.reusableBytes)} MiB reusable inside SQLite`);
    if (!stats.candidates) continue;
    console.log(`  ${stats.candidates.length} eligible archived chats older than ${values.days} days`);
    candidates.push(...stats.candidates);
    if (values.list) for (const row of stats.candidates) console.log(row.id, new Date(row.time_archived).toISOString());
  }
  const id = values["delete-archived"];
  if (id === undefined) return;
  const matches = candidates.filter(row => row.id === id);
  if (matches.length !== 1) throw new Error("Choose one eligible conversation from --list.");
  await deleteArchived(matches[0], values.workspace);
  console.log("Deleted the selected archived conversation. SQLite can reuse the space.");
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
