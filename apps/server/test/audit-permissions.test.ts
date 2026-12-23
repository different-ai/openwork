import assert from "node:assert/strict";
import { constants } from "node:fs";
import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { auditLogPath, readAuditEntries, readLastAudit, recordAudit } from "../src/audit.js";
import type { AuditEntry } from "../src/types.js";

const workspaceId = "ws_audit_test";
const previous: AuditEntry = {
  id: "previous",
  workspaceId,
  actor: { type: "host" },
  action: "write",
  target: "example.txt",
  summary: "Previous write",
  timestamp: 1,
};
const latest: AuditEntry = { ...previous, id: "latest", summary: "Latest write", timestamp: 2 };

async function fixture(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "openwork-audit-"));
  const dataDir = join(root, "data");
  const workspaceRoot = join(root, "workspace");
  const originalDataDir = process.env.OPENWORK_DATA_DIR;
  process.env.OPENWORK_DATA_DIR = dataDir;
  t.after(async () => {
    if (originalDataDir === undefined) delete process.env.OPENWORK_DATA_DIR;
    else process.env.OPENWORK_DATA_DIR = originalDataDir;
    await rm(root, { recursive: true, force: true });
  });
  const primary = join(dataDir, "audit", `${workspaceId}.jsonl`);
  assert.equal(auditLogPath(workspaceId), primary);
  await mkdir(workspaceRoot);
  return { dataDir, workspaceRoot, primary };
}

const jsonl = (entry: AuditEntry) => JSON.stringify(entry) + "\n";

test("audit entries append to the existing writable log", async (t) => {
  const { workspaceRoot, primary } = await fixture(t);
  await recordAudit(workspaceRoot, previous);
  await recordAudit(workspaceRoot, latest);

  assert.equal(await readFile(primary, "utf8"), jsonl(previous) + jsonl(latest));
  assert.deepEqual(await readAuditEntries(workspaceRoot, workspaceId), [latest, previous]);
  assert.deepEqual(await readLastAudit(workspaceRoot, workspaceId), latest);
});

const posixPermissions = {
  skip: process.platform === "win32" || process.geteuid?.() === 0
    ? "requires POSIX file permissions and a non-root user"
    : false,
};

test("audit history survives a read-only log and resuming primary writes", posixPermissions, async (t) => {
  const { dataDir, workspaceRoot, primary } = await fixture(t);
  await mkdir(dirname(primary), { recursive: true });
  await writeFile(primary, jsonl(previous));
  await chmod(primary, 0o444);
  await assert.rejects(access(primary, constants.W_OK), { code: "EACCES" });

  await recordAudit(workspaceRoot, latest);

  assert.deepEqual(await readAuditEntries(workspaceRoot, workspaceId), [latest, previous]);
  assert.deepEqual(await readLastAudit(workspaceRoot, workspaceId), latest);
  assert.equal(await readFile(primary, "utf8"), jsonl(previous));
  const fallback = join(dataDir, `audit-fallback-${workspaceId}.jsonl`);
  assert.equal(await readFile(fallback, "utf8"), jsonl(latest));
  assert.equal((await stat(fallback)).mode & 0o777, 0o600);
  assert.deepEqual(await readAuditEntries(workspaceRoot, "ws_other"), []);

  await chmod(primary, 0o600);
  const restored = { ...latest, id: "restored", timestamp: 3 };
  await recordAudit(workspaceRoot, restored);
  assert.equal(await readFile(primary, "utf8"), jsonl(previous) + jsonl(restored));
  assert.deepEqual(await readAuditEntries(workspaceRoot, workspaceId, 2), [restored, latest]);
  assert.deepEqual(await readLastAudit(workspaceRoot, workspaceId), restored);
});

test("a missing primary in a read-only audit directory uses the server journal", posixPermissions, async (t) => {
  const { workspaceRoot, primary } = await fixture(t);
  await mkdir(dirname(primary), { recursive: true });
  await chmod(dirname(primary), 0o500);
  await recordAudit(workspaceRoot, latest);
  assert.deepEqual(await readAuditEntries(workspaceRoot, workspaceId), [latest]);
  await assert.rejects(access(primary), { code: "ENOENT" });
});

test("inaccessible existing history fails explicitly instead of reporting a successful audit", posixPermissions, async (t) => {
  const { workspaceRoot, primary } = await fixture(t);
  await recordAudit(workspaceRoot, previous);
  await chmod(primary, 0o000);
  await assert.rejects(recordAudit(workspaceRoot, latest), { code: "audit_write_failed" });
  await assert.rejects(readLastAudit(workspaceRoot, workspaceId), { code: "audit_read_failed" });
  await chmod(primary, 0o600);
  assert.deepEqual(await readAuditEntries(workspaceRoot, workspaceId), [previous]);
});
