import { execFile } from "node:child_process";
import { cuaCheck, reapCua } from "../../../../worlds/lib/cua/host.ts";
import { fileURLToPath } from "node:url";
import { createConnection } from "mysql2/promise";
import { main as runWorldCli, parseWorldArgs, type PreflightCheck, type Reaper } from "@openwork/world";
import { DEFAULT_MYSQL_URL, localMysqlIsRunning, localRedisIsRunning } from "./place.ts";
import { daytonaLoginCheck, diagnoseWorldFailure, freestyleKeyCheck } from "./world-requirements.ts";

/**
 * What the world driver and its recipes load from this checkout. When a remote
 * world builds another commit, drift here means the driver is not that commit's.
 */
const WORLD_RECIPE_PATHS = ["worlds", "packages/world", "packages/world-freestyle", "evals/packages", ".devcontainer"];

const REPO_ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const WORLDS_DIRECTORY = fileURLToPath(new URL("../../../../worlds", import.meta.url));

// Health badges for worlds on this computer. Remote placements do not use them.
const dockerCheck: PreflightCheck = {
  id: "docker",
  label: "docker",
  places: ["local"],
  run: () => new Promise((resolve) => {
    execFile("docker", ["info"], (error) => resolve(error
      ? { ok: false, detail: "unavailable", hint: "start Docker Desktop" }
      : { ok: true }));
  }),
};

const mysqlCheck: PreflightCheck = {
  id: "mysql",
  label: "mysql",
  places: ["local"],
  async run() {
    return await localMysqlIsRunning()
      ? { ok: true }
      : { ok: false, detail: "unavailable", hint: "pnpm dev:den:mysql" };
  },
};

const redisCheck: PreflightCheck = {
  id: "redis",
  label: "redis",
  places: ["local"],
  async run() {
    return await localRedisIsRunning()
      ? { ok: true }
      : {
          ok: false,
          detail: "unavailable",
          hint: "start Redis on 127.0.0.1:6379 (Den worlds stall at sign-in without it)",
        };
  },
};

export { parseWorldArgs };

function isEphemeralDatabaseName(name: string): boolean {
  const prefix = "openwork_eval_";
  if (!name.startsWith(prefix)) return false;
  const suffix = name.slice(prefix.length);
  if (suffix.length < 1 || suffix.length > 60) return false;
  for (const character of suffix) {
    const code = character.charCodeAt(0);
    const lower = code >= 97 && code <= 122;
    const digit = code >= 48 && code <= 57;
    if (!lower && !digit && character !== "_") return false;
  }
  return true;
}

const dropEphemeralDatabase: Reaper = async (entry) => {
  if (!isEphemeralDatabaseName(entry.id)) {
    return { status: "skipped", reason: "outside allowed names" };
  }
  try {
    const url = new URL(process.env.OPENWORK_EVAL_MYSQL_URL?.trim() || DEFAULT_MYSQL_URL);
    url.pathname = "/";
    const connection = await createConnection(url.toString());
    try {
      await connection.query(`DROP DATABASE IF EXISTS \`${entry.id}\``);
    } finally {
      await connection.end();
    }
    return { status: "reaped" };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { status: "skipped", reason: `mysql unavailable: ${message}` };
  }
};

export function main(argv = process.argv.slice(2)): Promise<number> {
  return runWorldCli(argv, {
    cwd: REPO_ROOT,
    worldsDirectory: WORLDS_DIRECTORY,
    preflight: [dockerCheck, mysqlCheck, redisCheck, daytonaLoginCheck, freestyleKeyCheck, cuaCheck],
    diagnose: diagnoseWorldFailure,
    recipePaths: WORLD_RECIPE_PATHS,
    reapers: {
      "mysql-db": dropEphemeralDatabase,
      "cua-vm": reapCua,
      "daytona-windows-preview": async (entry) => {
        if (!/^openwork-world-win-[0-9a-f]{16}$/.test(entry.match ?? "") || !/^[a-zA-Z0-9-]{1,100}$/.test(entry.id)) {
          return { status: "skipped", reason: "outside Windows world ownership boundary" };
        }
        const { defaultDaytonaExec } = await import("@openwork/hosts");
        const info = await defaultDaytonaExec(["info", entry.id, "-f", "json"], { timeoutMs: 30_000 });
        if (info.code !== 0) {
          return /not found|does not exist/i.test(info.stderr + info.stdout)
            ? { status: "missing" } : { status: "skipped", reason: "could not verify sandbox ownership" };
        }
        let value: unknown;
        try { value = JSON.parse(info.stdout); } catch { return { status: "skipped", reason: "invalid sandbox identity" }; }
        if (typeof value !== "object" || value === null || !("id" in value) || value.id !== entry.id
          || !("name" in value) || value.name !== entry.match || !("public" in value) || value.public !== false
          || !("snapshot" in value) || value.snapshot !== "windows-medium") {
          return { status: "skipped", reason: "sandbox ownership mismatch" };
        }
        const { deleteSandboxes } = await import("@openwork/hosts");
        await deleteSandboxes([entry.id], { log: () => {} });
        return { status: "reaped" };
      },
      "freestyle-evidence": async (entry) => {
        if (entry.match !== entry.id) return { status: "skipped", reason: "identity mismatch" };
        const { deleteEvidenceVm } = await import("../../../../packages/world-freestyle/src/checkpoints.ts");
        await deleteEvidenceVm(entry.id);
        return { status: "reaped" };
      },
      "freestyle-preview": async (entry) => {
        if (entry.match !== entry.id) return { status: "skipped", reason: "identity mismatch" };
        const { deletePreview } = await import("../../../../packages/world-freestyle/src/index.ts");
        await deletePreview(entry.id);
        return { status: "reaped" };
      },
    },
  });
}
