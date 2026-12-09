import assert from "node:assert/strict"
import { execFile, spawnSync } from "node:child_process"
import { once } from "node:events"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { delimiter, join } from "node:path"
import { test, type TestContext } from "node:test"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import { buildCliTarGz } from "../../../ee/apps/landing/lib/pack-cli.ts"

const route = readFileSync(new URL("../../../ee/apps/landing/app/cli/install.ps1/route.ts", import.meta.url), "utf8")
const match = route.match(/const installScript = (`[\s\S]*?`);/)
assert.ok(match?.[1], "expected installScript template in route.ts")
const script: string = runInNewContext(match[1])
const cliRoot = fileURLToPath(new URL("..", import.meta.url))
const realArchive = buildCliTarGz(cliRoot)
const timeout = 120_000
const windows = process.platform === "win32"
const pwshArgs = ["-NoProfile", "-NonInteractive", ...(windows ? ["-ExecutionPolicy", "Bypass"] : [])]
const probe = spawnSync("pwsh", ["-NoProfile", "-Version"], { timeout })
const pwshOptions = { skip: probe.error && "code" in probe.error && probe.error.code === "ENOENT" ? "pwsh is not on PATH" : false }
const zipName = "node-v24.22.1-win-x64.zip"
const cliRequest = "/openwork-cli.tar.gz"
const manifestRequest = "/dist/SHASUMS256.txt"
const zipRequest = `/dist/${zipName}`

function runPwsh(args: string[], env: NodeJS.ProcessEnv): Promise<{ status: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    execFile("pwsh", [...pwshArgs, ...args], { encoding: "utf8", env, timeout }, (error, stdout, stderr) => {
      if (!error) {
        resolve({ status: 0, stdout, stderr })
      } else if (typeof error.code === "number") {
        resolve({ status: error.code, stdout, stderr })
      } else {
        reject(new Error(`PowerShell failed to complete: ${error.message}\n${stderr}`, { cause: error }))
      }
    })
  })
}

const shQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

function writeShim(dir: string, name: string, unix: string, cmd: string) {
  writeFileSync(join(dir, name + (windows ? ".cmd" : "")), windows ? `@echo off\r\n${cmd}\r\n` : `#!/bin/sh\n${unix}\n`, { mode: 0o755 })
}

function fixture(t: TestContext, version = "24.22.1", layout: "siblings" | "split" = "siblings") {
  const dir = mkdtempSync(join(tmpdir(), "openwork installer's test-"))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const shims = join(dir, "shims")
  const root = join(dir, "profilé")
  const binDir = join(root, "bin")
  const installDir = join(layout === "siblings" ? root : join(dir, "alternate"), "cli")
  const installer = join(dir, "install.ps1")
  const marker = join(dir, "decoy-ran")
  mkdirSync(shims)
  writeFileSync(installer, script)
  writeShim(shims, "node", `if [ "$1" = "--version" ]; then\n  echo v${version}\n  exit 0\nfi\nexec ${shQuote(process.execPath)} "$@"`,
    `if "%~1"=="--version" (\r\n  echo v${version}\r\n  exit /b 0\r\n)\r\n"${process.execPath.replaceAll("%", "%%")}" %*`)
  const pathKey = Object.keys(process.env).find(key => windows ? key.toUpperCase() === "PATH" : key === "PATH") ?? "PATH"
  const env = {
    ...process.env,
    [pathKey]: `${shims}${delimiter}${process.env[pathKey] ?? ""}`,
    HOME: dir,
    USERPROFILE: dir,
    NO_PROXY: "127.0.0.1",
    no_proxy: "127.0.0.1",
    PROCESSOR_ARCHITECTURE: "AMD64",
    OPENWORK_BIN_DIR: binDir,
    OPENWORK_INSTALL_DIR: installDir,
    OPENWORK_INSTALLER_TEST_PATH: installer,
    OPENWORK_INSTALLER_TEST_MARKER: marker,
  }
  return { env, installer, binDir, installDir, shims, marker }
}

async function serveFixtures(t: TestContext, manifestFileName = zipName) {
  const requests: string[] = []
  const fixtures = new Map<string, Buffer | string>([
    [cliRequest, realArchive],
    [manifestRequest, `${"0".repeat(64)}  ${manifestFileName}\n`],
    [zipRequest, Buffer.from("fixture zip bytes")],
  ])
  const server = createServer((req, res) => {
    const path = req.url ?? ""
    const body = fixtures.get(path)
    requests.push(path)
    res.writeHead(body === undefined ? 404 : 200, { connection: "close" })
    res.end(body)
  })
  server.listen(0, "127.0.0.1")
  t.after(async () => {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  })
  await once(server, "listening")
  const address = server.address()
  assert.ok(address && typeof address !== "string")
  const origin = `http://127.0.0.1:${address.port}`
  return { requests, env: { OPENWORK_CLI_TARBALL_URL: `${origin}${cliRequest}`, OPENWORK_NODE_DIST_URL: `${origin}/dist` } }
}

test("Windows installer route serves the static PowerShell script", async () => {
  assert.match(route, /export const dynamic = "force-static"/)
  assert.match(route, /export function GET\(\)/)
  const { GET }: { GET(): Response } = runInNewContext(`${route.replace(/^export /gm, "")}\n({ GET });`, { Response })
  const response = GET()
  assert.equal(response.headers.get("content-type"), "text/plain; charset=utf-8")
  assert.equal(response.headers.get("cache-control"), "public, max-age=300, stale-while-revalidate=3600")
  assert.equal(await response.text(), script)
})

test("Windows installer declares its downloads and wrappers without invoking a bare openwork", () => {
  for (const expected of [
    "https://openworklabs.com/openwork-cli.tar.gz",
    "https://nodejs.org/dist/v24.22.1",
    "OPENWORK_BIN_DIR",
    "OPENWORK_INSTALL_DIR",
    "OPENWORK_CLI_TARBALL_URL",
    "OPENWORK_NODE_DIST_URL",
    "SHASUMS256.txt",
    "Get-FileHash",
    "openwork.cmd",
    "openwork.ps1",
  ]) {
    assert.ok(script.includes(expected), `expected script to contain ${expected}`)
  }
  assert.doesNotMatch(script, /undefined|\$\{/)
  assert.doesNotMatch(script, /(?:^|[;|&{(])\s*["']?openwork(?=["'\s;)])/im)
})

test("Windows installer suppresses progress and resolves tar before invoking it", () => {
  assert.match(script, /\$ProgressPreference = 'SilentlyContinue'/)
  assert.match(script, /System32\\tar\.exe.*Sysnative\\tar\.exe/)
  assert.doesNotMatch(script, /(?:^|[;|&{(])\s*["']?tar(?:\.exe)?(?=["'\s;)])/im)
  assert.match(script, /& \$tar\.Path @tarArgs -xzf/)
})

test("served Windows installer parses as PowerShell", pwshOptions, async t => {
  const { env } = fixture(t)
  const result = await runPwsh(["-Command", `
    $tokens = $null
    $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseFile($env:OPENWORK_INSTALLER_TEST_PATH, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { $errors | Out-String | Write-Error; exit 1 }
  `], env)
  assert.equal(result.status, 0, result.stderr)
})

test("Windows installer under RemoteSigned reuses Node and writes both wrappers", pwshOptions, async t => {
  const files = fixture(t)
  const http = await serveFixtures(t)
  const env = { ...files.env, ...http.env, OPENWORK_INSTALL_EXECUTION_POLICY: "RemoteSigned" }
  const result = await runPwsh(["-Command", `
    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'Continue'
    Get-Content -LiteralPath $env:OPENWORK_INSTALLER_TEST_PATH -Raw | Invoke-Expression
    if ($ProgressPreference -ne 'Continue') { throw 'Installer changed the caller progress preference' }
  `], env)
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(http.requests, [cliRequest])
  assert.deepEqual(readdirSync(files.installDir), ["app"])
  assert.deepEqual(readdirSync(files.binDir).sort(), ["openwork.cmd", "openwork.ps1"])
  const cmdBytes = readFileSync(join(files.binDir, "openwork.cmd"))
  assert.ok(cmdBytes.every(byte => byte < 128), "expected ASCII bytes with no BOM")
  const cmdWrapper = cmdBytes.toString("ascii")
  assert.equal(cmdWrapper, [
    "@echo off",
    "setlocal DisableDelayedExpansion",
    `"${join(files.shims, windows ? "node.cmd" : "node")}" "%~dp0..\\cli\\app\\bin\\openwork.mjs" %*`,
    "",
  ].join("\r\n"))
  assert.ok(!cmdWrapper.includes(files.installDir))
  assert.match(result.stdout, /\[Environment\]::SetEnvironmentVariable\("Path",/)
  assert.match(result.stdout, /\$env:PATH = /)
  const version = await runPwsh(["-File", join(files.binDir, "openwork.ps1"), "--version"], env)
  assert.equal(version.status, 0, version.stderr)
  assert.equal(version.stdout.trim(), "0.1.0")
})

test("Windows installer under Restricted removes the stale PowerShell wrapper and explains why", pwshOptions, async t => {
  const files = fixture(t)
  mkdirSync(files.binDir, { recursive: true })
  writeFileSync(join(files.binDir, "openwork.ps1"), "throw 'stale wrapper'")
  const http = await serveFixtures(t)
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env, OPENWORK_INSTALL_EXECUTION_POLICY: "Restricted" })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(http.requests, [cliRequest])
  assert.deepEqual(readdirSync(files.binDir), ["openwork.cmd"])
  assert.match(result.stdout, /openwork runs through openwork\.cmd because this computer's PowerShell policy does not run local scripts/)
})

test("Windows CMD wrapper keeps quoted absolute paths when bin and install have different parents", pwshOptions, async t => {
  const files = fixture(t, "24.22.1", "split")
  const http = await serveFixtures(t)
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(http.requests, [cliRequest])
  const cmdWrapper = readFileSync(join(files.binDir, "openwork.cmd"), "utf8")
  assert.ok(!cmdWrapper.includes("%~dp0"))
  assert.ok(cmdWrapper.includes(`"${join(files.shims, windows ? "node.cmd" : "node")}" "${join(files.installDir, "app", "bin", "openwork.mjs")}" %*\r\n`))
})

test("Windows user PATH guidance is idempotent without touching the environment or registry", pwshOptions, async t => {
  const files = fixture(t)
  const http = await serveFixtures(t)
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env })
  assert.equal(result.status, 0, result.stderr)
  const guidance = result.stdout.split(/\r?\n/).find(line => line.includes('[Environment]::SetEnvironmentVariable("Path", $args[0], "User")'))
  assert.ok(guidance)
  const scratchGuidance = guidance
    .replace('([Environment]::GetEnvironmentVariable("Path", "User"))', '$scratch.Path')
    .replace('[Environment]::SetEnvironmentVariable("Path", $args[0], "User")', '$scratch.Path = $args[0]')
  assert.doesNotMatch(scratchGuidance, /\[Environment\]::|\$env:/)
  const outcome = await runPwsh(["-Command", `
    $ErrorActionPreference = 'Stop'
    $scratch = @{ Path = '' }
    1..2 | ForEach-Object { Invoke-Expression $env:OPENWORK_TEST_PATH_GUIDANCE }
    $scratch.Path
    $scratch.Path = $env:OPENWORK_BIN_DIR.ToUpperInvariant() + [char]92
    1..2 | ForEach-Object { Invoke-Expression $env:OPENWORK_TEST_PATH_GUIDANCE }
    $scratch.Path
  `], { ...files.env, OPENWORK_TEST_PATH_GUIDANCE: scratchGuidance })
  assert.equal(outcome.status, 0, outcome.stderr)
  assert.deepEqual(outcome.stdout.trim().split(/\r?\n/), [files.binDir, `${files.binDir.toUpperCase()}\\`])
})

const unixShimOptions = { skip: pwshOptions.skip || (windows ? "uses POSIX shims for Windows executables" : false) }

test("Windows CMD wrapper also makes the private Node path relative and escapes literal percent signs", unixShimOptions, async t => {
  const files = fixture(t, "24.22.0")
  const installDir = join(files.installDir, "..", "cli%test")
  const nodeDir = join(installDir, "node")
  mkdirSync(nodeDir, { recursive: true })
  writeShim(nodeDir, "node.exe", "echo v24.22.1", "")
  const http = await serveFixtures(t)
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env, OPENWORK_INSTALL_DIR: installDir })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(http.requests, [cliRequest])
  const cmdBytes = readFileSync(join(files.binDir, "openwork.cmd"))
  assert.ok(cmdBytes.every(byte => byte < 128), "expected ASCII bytes with no BOM")
  assert.ok(cmdBytes.toString("ascii").includes('"%~dp0..\\cli%%test\\node\\node.exe" "%~dp0..\\cli%%test\\app\\bin\\openwork.mjs" %*\r\n'))
})

test("Windows installer passes --force-local to a GNU tar found on PATH", unixShimOptions, async t => {
  const files = fixture(t)
  const http = await serveFixtures(t)
  writeShim(files.shims, "tar", `if [ "$1" = '--version' ]; then
  echo 'tar (GNU tar) fixture'
  exit 0
fi
[ "$1" = '--force-local' ] || exit 1
shift
exec /usr/bin/tar "$@"`, "")
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env, SystemRoot: "" })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(http.requests, [cliRequest])
})

test("Windows installer tries System32, then Sysnative, before consulting PATH for tar", unixShimOptions, async t => {
  const files = fixture(t)
  const http = await serveFixtures(t)
  const root = join(files.shims, "system")
  for (const dir of ["System32", "Sysnative"]) {
    const location = join(root, dir)
    mkdirSync(location, { recursive: true })
    writeShim(location, "tar.exe", `[ "$1" = '-xzf' ] || exit 1\necho '${dir} fixture'\nexec /usr/bin/tar "$@"`, "")
  }
  writeShim(files.shims, "tar", "exit 1", "")
  const env = { ...files.env, ...http.env, SystemRoot: root }
  const system32 = await runPwsh(["-File", files.installer], env)
  assert.equal(system32.status, 0, system32.stderr)
  assert.match(system32.stdout, /System32 fixture/)
  rmSync(join(root, "System32", "tar.exe"))
  const sysnative = await runPwsh(["-File", files.installer], env)
  assert.equal(sysnative.status, 0, sysnative.stderr)
  assert.match(sysnative.stdout, /Sysnative fixture/)
  assert.deepEqual(http.requests, [cliRequest, cliRequest])
})

test("Windows installer rejects a Node ZIP with the wrong checksum before downloading the CLI", pwshOptions, async t => {
  const files = fixture(t, "24.22.0")
  const http = await serveFixtures(t)
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /checksum mismatch/i)
  assert.deepEqual(http.requests, [manifestRequest, zipRequest])
  assert.deepEqual(readdirSync(files.installDir), [])
})

test("Windows installer rejects prerelease Node and requires a checksum for the exact ZIP name", pwshOptions, async t => {
  const files = fixture(t, "24.22.1-rc.1")
  const http = await serveFixtures(t, `${zipName}.other`)
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env })
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /no SHA-256 checksum/i)
  assert.deepEqual(http.requests, [manifestRequest])
  assert.deepEqual(readdirSync(files.installDir), [])
})

test("Windows installer reports a shadowing openwork without executing it", pwshOptions, async t => {
  const files = fixture(t)
  const http = await serveFixtures(t)
  writeShim(files.shims, "openwork", `printf 'ran' > "$OPENWORK_INSTALLER_TEST_MARKER"`, `echo ran>"%OPENWORK_INSTALLER_TEST_MARKER%"`)
  const result = await runPwsh(["-File", files.installer], { ...files.env, ...http.env })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(http.requests, [cliRequest])
  assert.match(result.stdout, /appears earlier on your PATH/)
  assert.ok(result.stdout.includes(join(files.shims, windows ? "openwork.cmd" : "openwork")))
  assert.equal(existsSync(files.marker), false)
})
