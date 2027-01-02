import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { deleteArchived, inspectHistory } from "./history-storage.mjs";

test("history preview protects active, unarchived, suspended, queued and linked chats", t => {
  const root = mkdtempSync(join(tmpdir(), "history-"));
  const path = join(root, "history.db");
  t.after(() => rmSync(root, { recursive: true, force: true }));
  assert.equal(inspectHistory(path, 90), undefined);
  assert.throws(() => inspectHistory(path, -1));
  const db = new DatabaseSync(path);
  db.exec(`
    CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT DEFAULT '/test', time_archived INTEGER DEFAULT 2, time_updated INTEGER DEFAULT 2,
      time_busy INTEGER DEFAULT 1, time_idle INTEGER DEFAULT 2, parent_id TEXT, fork_session_id TEXT,
      share_url TEXT, time_suspended INTEGER, time_compacting INTEGER);
    CREATE TABLE session_inbox (session_id TEXT);
    CREATE TABLE job (session_id TEXT, child_session_id TEXT);
    INSERT INTO session_v2 (id) VALUES ('ses_ok'), ('ses_parent'), ('ses_queued'), ('ses_job'), ('ses_job_child');
    INSERT INTO session_v2 (id, time_busy) VALUES ('ses_busy', 3);
    INSERT INTO session_v2 (id, time_archived) VALUES ('ses_live', NULL), ('ses_recent', 9999999999999);
    INSERT INTO session_v2 (id, time_suspended) VALUES ('ses_suspended', 1);
    INSERT INTO session_v2 (id, parent_id) VALUES ('ses_child', 'ses_parent');
    INSERT INTO session_inbox VALUES ('ses_queued');
    INSERT INTO job VALUES ('ses_job', 'ses_job_child');
  `);
  db.close();
  assert.deepEqual(inspectHistory(path, 90).candidates.map(row => row.id), ["ses_ok"]);
});

test("history removal rechecks an exact archive against a local server and refuses active shells", async t => {
  const env = { OPENWORK_SERVER_URL: "http://127.0.0.1:1", OPENWORK_SERVER_TOKEN: "fixture" };
  const candidate = { id: "ses_one", directory: "/test", time_archived: 2, time_updated: 3 };
  const sent = [];
  let shells = [{ metadata: { sessionID: candidate.id }, status: "running" }];
  const session = { id: candidate.id, location: { directory: "/test" }, time: { archived: 2, updated: 3, busy: 1, idle: 3 } };
  t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "error");
    if (init.method === "DELETE") { sent.push(url.pathname); return new Response(null, { status: 204 }); }
    return Response.json({ data: url.pathname.endsWith("/shell") ? shells : session });
  });
  await assert.rejects(deleteArchived(candidate, "ws_one", { ...env, OPENWORK_SERVER_URL: "https://example.com" }), /local/);
  await assert.rejects(deleteArchived(candidate, "ws_one", env), /running commands/);
  shells = [];
  await assert.rejects(deleteArchived({ ...candidate, time_updated: 1 }, "ws_one", env), /changed/);
  await assert.rejects(deleteArchived({ ...candidate, directory: "/elsewhere" }, "ws_one", env), /changed/);
  assert.deepEqual(sent, []);
  await deleteArchived(candidate, "ws_one", env);
  assert.deepEqual(sent, ["/workspace/ws_one/opencode2/api/session/ses_one"]);
});
