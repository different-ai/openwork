import { lstat, open } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import { openRuntimeSqliteDatabase, type RuntimeSqliteDatabase } from "../runtime-db.js";
import type { ImageMeter } from "./image-service.js";

const money = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const identifier = z.string().min(1).max(512).refine(value => value === value.trim() && !value.includes("\0"));
const charge = z.strictObject({
  requestId: identifier, workspaceId: identifier, provider: identifier, model: identifier, priceMicroUsd: money.positive(),
});
const states = z.enum(["reserved", "unknown", "generated", "not_dispatched"]);
const pendingRow = charge.extend({ state: z.enum(["reserved", "unknown"]), createdAt: z.number().int() });
const summary = z.object({ limitMicroUsd: money, chargedMicroUsd: money, heldMicroUsd: money });
type Connection = RuntimeSqliteDatabase["sqlite"];
type FinalState = "not_dispatched" | "generated";

function transaction<T>(sqlite: Connection, run: () => T) {
  sqlite.exec("BEGIN IMMEDIATE");
  try {
    const result = run();
    sqlite.exec("COMMIT");
    return result;
  } catch (error) {
    sqlite.exec("ROLLBACK");
    throw error;
  }
}

function balance(sqlite: Connection, workspaceId: string) {
  const result = sqlite.prepare(`SELECT b.cap AS limitMicroUsd,
    COALESCE(SUM(CASE WHEN r.state = 'generated' THEN r.price ELSE 0 END), 0) AS chargedMicroUsd,
    COALESCE(SUM(CASE WHEN r.state IN ('reserved', 'unknown') THEN r.price ELSE 0 END), 0) AS heldMicroUsd
    FROM image_budgets b LEFT JOIN image_requests r ON b.workspace = r.workspace
    WHERE b.workspace = ? GROUP BY b.workspace`).get(workspaceId);
  if (!result) return null;
  const row = summary.parse(result);
  const availableMicroUsd = money.parse(row.limitMicroUsd - row.chargedMicroUsd - row.heldMicroUsd);
  return { ...row, availableMicroUsd };
}

async function connect(path: string) {
  if (!isAbsolute(path)) throw new Error("Use an absolute image ledger path");
  const file = await lstat(path);
  if (!file.isFile() || file.nlink !== 1) throw new Error("Expected a dedicated image ledger file");
  const database = await openRuntimeSqliteDatabase(path);
  try {
    database.sqlite.exec("PRAGMA foreign_keys = ON");
    database.sqlite.exec("PRAGMA synchronous = FULL");
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}

export async function createImageBudget(path: string, limitsMicroUsd: Readonly<Record<string, number>>) {
  const limits = Object.entries(limitsMicroUsd).map(([key, value]) => ({ workspace: identifier.parse(key), cap: money.parse(value) }));
  if (!limits.length || !isAbsolute(path)) throw new Error("Supply an absolute ledger path and workspace limits");
  const file = await open(path, "wx", 0o600);
  await file.close();
  const db = await connect(path);
  try {
    const { sqlite } = db;
    transaction(sqlite, () => {
      sqlite.exec(`CREATE TABLE image_budgets (workspace TEXT PRIMARY KEY NOT NULL, cap INTEGER NOT NULL CHECK (cap >= 0)) STRICT;
        CREATE TABLE image_requests (
          request TEXT PRIMARY KEY NOT NULL, workspace TEXT NOT NULL REFERENCES image_budgets(workspace),
          provider TEXT NOT NULL, model TEXT NOT NULL, price INTEGER NOT NULL CHECK (price > 0),
          state TEXT NOT NULL CHECK (state IN ('reserved', 'unknown', 'generated', 'not_dispatched')),
          created INTEGER NOT NULL, updated INTEGER NOT NULL
        ) STRICT;
        CREATE INDEX image_by_workspace ON image_requests(workspace, state);`);
      const insert = sqlite.prepare("INSERT INTO image_budgets (workspace, cap) VALUES (?, ?)");
      for (const row of limits) insert.run(row.workspace, row.cap);
    });
  } finally {
    db.close();
  }
}

export async function openImageBudget(path: string) {
  const db = await connect(path);
  const { sqlite } = db;
  try {
    if (!sqlite.prepare("SELECT workspace FROM image_budgets LIMIT 1").get()) throw new Error("Image ledger has no limits");
    sqlite.prepare("SELECT request FROM image_requests LIMIT 1").get();
  } catch (error) {
    db.close();
    throw error;
  }
  function settle(requestId: string, next: FinalState | "unknown", offline: boolean) {
    transaction(sqlite, () => {
      const row = sqlite.prepare("SELECT state FROM image_requests WHERE request = ?").get(requestId);
      const { state } = z.object({ state: states }).parse(row);
      if (state === next) return;
      if (offline ? state !== "unknown" && state !== "reserved" : state !== "reserved") throw new Error("Conflicting image settlement");
      sqlite.prepare("UPDATE image_requests SET state = ?, updated = ? WHERE request = ?").run(next, Date.now(), requestId);
    });
  }
  const meter: ImageMeter = Object.freeze({
    async reserve(input, signal) {
      const { workspaceId, requestId, provider, model, priceMicroUsd } = charge.parse(input);
      signal.throwIfAborted();
      return transaction(sqlite, () => {
        const budget = balance(sqlite, workspaceId);
        if (!budget || budget.availableMicroUsd < priceMicroUsd) return null;
        const now = Date.now();
        sqlite.prepare(`INSERT INTO image_requests (request, workspace, provider, model, price, state, created, updated)
          VALUES (?, ?, ?, ?, ?, 'reserved', ?, ?)`).run(requestId, workspaceId, provider, model, priceMicroUsd, now, now);
        return { finish: async (outcome: FinalState | "unknown") => settle(requestId, outcome, false) };
      });
    },
  });
  return Object.freeze({
    meter,
    balance: (workspaceId: string) => balance(sqlite, identifier.parse(workspaceId)),
    pending: (workspaceId: string) => sqlite.prepare(`SELECT request AS requestId, workspace AS workspaceId,
      provider, model, price AS priceMicroUsd, state, created AS createdAt FROM image_requests
      WHERE workspace = ? AND state IN ('reserved', 'unknown') ORDER BY created, request`)
      .all(identifier.parse(workspaceId)).map(row => pendingRow.parse(row)),
    reconcileOffline(requestId: string, final: FinalState) {
      settle(identifier.parse(requestId), z.enum(["generated", "not_dispatched"]).parse(final), true);
    },
    close: db.close,
  });
}
