import { execFile } from "node:child_process";
import { lstat } from "node:fs/promises";
import { promisify } from "node:util";

const run = promisify(execFile);
const windowsAccess = `
$path = $env:OPENWORK_PRIVATE_PATH
$access = if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }
[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$access.Sddl`;

export function windowsAccessIsPrivate(caller: string, sddl: string): boolean {
  const trusted = new Set([caller, "SY", "BA"]);
  const [ownerAndGroup = "", access = ""] = sddl.split("D:");
  const owner = /^O:(.+?)(?=G:|$)/.exec(ownerAndGroup)?.[1] ?? "";
  const grants = [...access.matchAll(/\(([^)]*)\)/g)]
    .map((entry) => (entry[1] ?? "").split(";"))
    .filter(([kind]) => kind !== "D");
  return trusted.has(owner) && grants.length > 0 && grants.every((grant) => trusted.has(grant[5] ?? ""));
}

export async function isPrivateToCaller(path: string, mode: number): Promise<boolean> {
  if (process.platform !== "win32") {
    const stat = await lstat(path);
    return stat.uid === process.getuid?.() && (stat.mode & 0o777) === mode;
  }
  const { stdout } = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", windowsAccess],
    { env: { ...process.env, OPENWORK_PRIVATE_PATH: path }, windowsHide: true });
  const [caller = "", sddl = ""] = stdout.trim().split(/\r?\n/);
  return windowsAccessIsPrivate(caller, sddl);
}
