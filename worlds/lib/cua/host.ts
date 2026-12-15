import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import type { PreflightCheck } from "../../../packages/world/src/preflight.ts";
import type { Reaper } from "../../../packages/world/src/reaper.ts";

const exec = promisify(execFile);
export const VM_NAME = /^[a-z][a-z0-9-]{0,19}-world-[0-9a-f]{16}$/;
export const destination = () => process.env.OPENWORK_CUA_SSH?.trim() || "";
const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;

/** The host runs Cua and a fixed disk preflight. Repository contents run only inside the guest. */
export function hostCommand(
  args: string[],
  tunnel?: { local: number; remote: number },
  host = destination(),
): [string, string[]] {
  if (!host) return ["cua", args];
  if (!/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(host))
    throw new Error("OPENWORK_CUA_SSH must be a trusted SSH host alias or user@host.");
  // A PTY ties the blocking port-forward process to the SSH connection. Binary transfers never use one.
  return [
    "ssh",
    [
      tunnel ? "-tt" : "-T",
      "-oBatchMode=yes",
      "-oStrictHostKeyChecking=yes",
      "-oConnectTimeout=10",
      "-oServerAliveInterval=20",
      "-oExitOnForwardFailure=yes",
      ...(tunnel ? ["-L", `127.0.0.1:${tunnel.local}:127.0.0.1:${tunnel.remote}`] : []),
      host,
      `exec ~/.local/bin/cua ${args.map(quote).join(" ")}`,
    ],
  ];
}

export function requireParityHeadroom(output: string) {
  const row = output.trim().split("\n").at(-1)?.trim().split(/\s+/);
  const available = Number(row?.[3]);
  if (!Number.isSafeInteger(available) || available < 35 * 1024 * 1024) {
    throw new Error("The Cua host needs at least 35 GiB available on its data volume before starting chat parity.");
  }
}

export async function checkParityHeadroom() {
  const volume = "/System/Volumes/Data";
  const [cmd, args] = hostCommand([]);
  const result = cmd === "ssh"
    ? await exec(cmd, [...args.slice(0, -1), `exec /bin/df -kP ${volume}`], { timeout: 15000 })
    : await exec("/bin/df", ["-kP", volume]);
  requireParityHeadroom(result.stdout);
}

export function start(args: string[], tunnel?: { local: number; remote: number }) {
  const [cmd, argv] = hostCommand(args, tunnel);
  return spawn(cmd, argv, { stdio: ["pipe", "pipe", "pipe"] });
}

export const cuaCheck: PreflightCheck = {
  id: "cua",
  label: "Cua Linux microVM",
  places: ["cua"],
  blocking: true,
  timeoutMs: 25_000,
  needs: "A Cua host with the vz microVM runtime and a trusted connection",
  fix: "Install Cua on an Apple silicon Mac, or set OPENWORK_CUA_SSH to an SSH alias for a Mac with ~/.local/bin/cua.",
  async run() {
    const [cmd, args] = hostCommand(["runtime", "doctor"]);
    const { stdout, stderr } = await exec(cmd, args, { timeout: 22_000 });
    const ok = /^vz\s+ok\b/m.test(stdout + stderr);
    return { ok, detail: ok ? "vz available" : "Cua vz unavailable; check cua runtime doctor" };
  },
};

export const reapCua: Reaper = async (entry, { exec }) => {
  if (!VM_NAME.test(entry.id) || entry.match !== (destination() || "local"))
    return { status: "skipped", reason: "wrong Cua host or unrecognized VM name" };
  const [cmd, args] = hostCommand(["sb", "rm", "--force", `local:${entry.id}`]);
  const result = await exec(cmd, args, 60_000);
  if (result.code === 0) return { status: "reaped" };
  if (/sandbox .*not found|no such sandbox/i.test(result.stderr)) return { status: "missing" };
  return { status: "skipped", reason: "Cua cleanup failed; check connectivity and retry world down" };
};
