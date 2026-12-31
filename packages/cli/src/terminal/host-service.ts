import { execFileSync } from "node:child_process"
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { userInfo } from "node:os"
import { basename, join } from "node:path"
import { fileURLToPath } from "node:url"
import { CliError } from "../io.ts"

const label = "com.openwork.enrolled-computer"
const entry = fileURLToPath(new URL("./host-worker.ts", import.meta.url))
const xml = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
const unit = (s: string) => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("%", "%%").replaceAll("$", () => "$$")}"`
export const stateDir = (home: string) => join(home, ".openwork", "enrolled-computer")

function windows(script: string, env: Record<string, string>) {
  const powershell = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe")
  try {
    execFileSync(powershell, ["-NoProfile", "-NonInteractive", "-Command", `
      $ErrorActionPreference = 'Stop'
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
      ${script}`], { env: { ...process.env, ...env }, stdio: "pipe", timeout: 30_000 })
  } catch {
    throw new CliError("service_failed", "Check your Windows account's permission to register a startup task, or use --temporary.")
  }
}

function windowsService(install: boolean) {
  const setup = `
    $action = New-ScheduledTaskAction -Execute $env:OW_NODE -Argument ('"' + $env:OW_ENTRY + '"')
    $principal = New-ScheduledTaskPrincipal -UserId $sid.Value -LogonType S4U -RunLevel Limited
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { throw 'Already installed' }
    Register-ScheduledTask -TaskName $name -Trigger (New-ScheduledTaskTrigger -AtStartup) -Action $action -Principal $principal -Settings $settings
    try { Start-ScheduledTask -TaskName $name }
    catch { Unregister-ScheduledTask -TaskName $name -Confirm:$false; throw }
  `
  const remove = `
    if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) {
      Stop-ScheduledTask -TaskName $name
      Unregister-ScheduledTask -TaskName $name -Confirm:$false
    }
  `
  windows(`$name = '${label}.' + $sid.Value\n${install ? setup : remove}`, { OW_NODE: process.execPath, OW_ENTRY: entry })
}

export function saveState(home: string, baseUrl: string, id: string, proof: string) {
  const dir = stateDir(home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const config = join(dir, "host.json")
  if (!lstatSync(dir).isDirectory()) throw new CliError("invalid_state", "The computer registration needs a private directory.")
  if (process.platform === "win32") windows(`
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    Set-Acl -LiteralPath $env:OW_DIR -AclObject $acl
  `, { OW_DIR: dir })
  writeFileSync(config, JSON.stringify({ baseUrl, id, proof }), { mode: 0o600, flag: "wx" })
}

export function readState(home: string) {
  const file = join(stateDir(home), "host.json")
  const info = lstatSync(file)
  if (!info.isFile() || (process.platform !== "win32" && (info.uid !== process.getuid?.() || (info.mode & 0o077)))) {
    throw new CliError("invalid_state", "The computer registration must be a private file owned by this user.")
  }
  const data = JSON.parse(readFileSync(file, "utf8"))
  const proof = data.proof
  if (typeof proof !== "string" || !/^[a-f0-9]{64}$/.test(proof) || typeof data.baseUrl !== "string" || typeof data.id !== "string") {
    throw new CliError("invalid_state", "Invalid computer registration.")
  }
  return { baseUrl: String(data.baseUrl), id: String(data.id), proof }
}

export function clearState(home: string) {
  for (const file of ["ready", "host.json"]) rmSync(join(stateDir(home), file), { force: true })
}

export function connected(home: string, id: string) {
  const path = join(stateDir(home), "ready")
  try {
    const info = lstatSync(path)
    return info.isFile() && Date.now() - info.mtimeMs < 45_000 && readFileSync(path, "utf8") === id
  } catch {
    return false
  }
}

export function bootService(platform: string, user: { uid: number; username: string; homedir: string }, command: string[]) {
  if (user.uid <= 0 || !Number.isSafeInteger(user.uid) || !user.username || [...command, user.username, user.homedir].some(s => /\p{Cc}/u.test(s))) {
    throw new CliError("invalid_service", "Enroll as a non-root user from a regular installation path.")
  }
  const name = `${label}.${user.uid}`
  if (platform === "darwin") return {
    file: `/Library/LaunchDaemons/${name}.plist`,
    content: `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>${name}</string>
<key>UserName</key><string>${xml(user.username)}</string>
<key>EnvironmentVariables</key><dict><key>HOME</key><string>${xml(user.homedir)}</string>
<key>PATH</key><string>/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin</string></dict>
<key>ProgramArguments</key><array>${command.map(s => `<string>${xml(s)}</string>`).join("")}</array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
<key>ThrottleInterval</key><integer>20</integer>
</dict></plist>`,
  }
  if (platform !== "linux") throw new CliError("unsupported_platform", "Use --temporary on this computer.")
  return {
    file: `/etc/systemd/system/${name}.service`,
    content: `[Unit]
Description=OpenWork enrolled computer
After=network-online.target
[Service]
User=${user.uid}
ExecStart=${command.map(unit).join(" ")}
Restart=on-failure
RestartSec=20
UMask=0077
[Install]
WantedBy=multi-user.target
`,
  }
}

export function service(install: boolean) {
  const command = [process.execPath, entry]
  if (process.platform === "win32") return windowsService(install)
  const { file, content } = bootService(process.platform, userInfo(), command)
  const mac = process.platform === "darwin"
  const sudo = (args: string[], input?: string) => execFileSync("/usr/bin/sudo", ["--", ...args], {
    stdio: [input ? "pipe" : "inherit", "ignore", "inherit"], input,
  })
  if (!install && !existsSync(file)) return
  const control = (start: boolean) => {
    if (mac) sudo(["/bin/launchctl", start ? "bootstrap" : "bootout", "system", file])
    else sudo(["/usr/bin/systemctl", start ? "enable" : "disable", "--now", basename(file)])
  }
  try {
    if (install) {
      if (existsSync(file)) throw new CliError("service_exists", `An existing service is installed at ${file}.`)
      try {
        sudo(["/usr/bin/tee", file], content)
        sudo(["/bin/chmod", "644", file])
        control(true)
      } catch (error) {
        if (existsSync(file)) {
          try { control(false) } catch {}
          sudo(["/bin/rm", "-f", file])
        }
        throw error
      }
    } else {
      try { control(false) } finally { sudo(["/bin/rm", "-f", file]) }
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError("service_failed", `Could not ${install ? "install" : "remove"} the OpenWork service. Check administrative access and ${file}.`)
  }
}
