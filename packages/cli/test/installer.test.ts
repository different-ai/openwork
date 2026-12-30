import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { fileURLToPath } from "node:url"
import { runInNewContext } from "node:vm"
import { buildCliTarGz } from "../scripts/pack-cli.ts"

const route = readFileSync(new URL("../../../ee/apps/landing/app/cli/install.sh/route.ts", import.meta.url), "utf8")
const match = route.match(/const installScript = (`[\s\S]*?`);/)
assert.ok(match?.[1], "expected installScript template in route.ts")
const script: string = runInNewContext(match[1])
const fixture = fileURLToPath(new URL("../../openwork-bootstrap/test/fixtures/node-version.mjs", import.meta.url))
const cliRoot = fileURLToPath(new URL("..", import.meta.url))
const realArchive = buildCliTarGz(cliRoot)
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`
const installerTest = process.platform === "win32" ? test.skip : test

function runInstall(
  systemVersion: string | null,
  options: { badChecksum?: boolean; preShadow?: boolean } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), "openwork-cli-installer-"))
  try {
    const shims = join(dir, "shims")
    const tree = join(dir, "tree")
    mkdirSync(shims)
    mkdirSync(join(tree, "node/bin"), { recursive: true })
    const wrapper = (version: string) =>
      `#!/bin/sh\nTEST_NODE_VERSION=${quote(version)}; export TEST_NODE_VERSION\nexec ${quote(process.execPath)} --import ${quote(fixture)} "$@"\n`
    const executable = (path: string, content: string) => {
      writeFileSync(path, content)
      chmodSync(path, 0o755)
    }
    executable(join(shims, "node"), systemVersion === null ? "#!/bin/sh\nexit 127\n" : wrapper(systemVersion))
    executable(join(tree, "node/bin/node"), wrapper("24.24.0"))
    const decoyMarker = join(dir, "decoy-invocations")
    if (options.preShadow) {
      executable(join(shims, "openwork"), `#!/bin/sh\necho invoked >> ${quote(decoyMarker)}\necho old-binary\n`)
    }
    const os = process.platform === "darwin" ? "darwin" : "linux"
    const tarball = `node-v24.24.0-${os}-${process.arch}.tar.gz`
    const nodeArchive = join(dir, tarball)
    const packed = spawnSync("tar", ["-czf", nodeArchive, "-C", tree, "node"], { encoding: "utf8" })
    assert.equal(packed.status, 0, packed.stderr)
    const sha = options.badChecksum ? "0".repeat(64) : createHash("sha256").update(readFileSync(nodeArchive)).digest("hex")
    const sums = join(dir, "sums")
    writeFileSync(sums, `${sha}  ${tarball}\n`)
    const cliArchive = join(dir, "openwork-cli.tar.gz")
    writeFileSync(cliArchive, realArchive)
    const trace = join(dir, "requests")
    const dist = "https://nodejs.org/dist/v24.24.0"
    executable(
      join(shims, "curl"),
      `#!/bin/sh
for url do :; done
printf '%s\\n' "$url" >> ${quote(trace)}
case "$url" in
  ${quote(`${dist}/SHASUMS256.txt`)}) cat ${quote(sums)} ;;
  ${quote(`${dist}/${tarball}`)}) cat ${quote(nodeArchive)} ;;
  'https://openworklabs.com/openwork-cli.tar.gz') cat ${quote(cliArchive)} ;;
  *) echo "Unexpected download: $url" >&2; exit 1 ;;
esac
`,
    )
    const installer = join(dir, "install.sh")
    writeFileSync(installer, script)
    const binDir = join(dir, "bin")
    const installDir = join(dir, "install")
    const result = spawnSync("sh", [installer], {
      encoding: "utf8",
      timeout: 15_000,
      env: {
        ...process.env,
        PATH: `${shims}:${process.env.PATH}`,
        HOME: dir,
        OPENWORK_BIN_DIR: binDir,
        OPENWORK_INSTALL_DIR: installDir,
      },
    })
    assert.ifError(result.error)
    let versionOut = ""
    let helpOut = ""
    if (result.status === 0) {
      const ver = spawnSync(join(binDir, "openwork"), ["--version"], { encoding: "utf8", timeout: 10_000 })
      assert.equal(ver.status, 0, ver.stderr)
      versionOut = ver.stdout.trim()
      const help = spawnSync(join(binDir, "openwork"), ["--help"], { encoding: "utf8", timeout: 10_000 })
      assert.equal(help.status, 0, help.stderr)
      helpOut = help.stdout
      const example = fileURLToPath(new URL("../../../examples/modules/local-notes", import.meta.url))
      for (const args of [["dev", example, "--once"], ["publish", example, "--dry-run"]]) {
        const packaged = spawnSync(join(binDir, "openwork"), [...args, "--json"], {
          cwd: dir, env: { HOME: dir, PATH: process.env.PATH }, encoding: "utf8", timeout: 10_000,
        })
        assert.equal(packaged.status, 0, packaged.stderr)
        const result = JSON.parse(packaged.stdout)
        assert.equal(result.manifest.id, "local-notes")
        assert.equal(args[0] === "dev" ? result.valid : result.dryRun, true)
      }
    }
    const requests = readFileSync(trace, "utf8").trim().split("\n").filter(Boolean)
    return { ...result, requests, dist, tarball, versionOut, helpOut, decoyInvoked: existsSync(decoyMarker) }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

installerTest("installer reuses supported system Node 24.24.0 and installs a working openwork command", () => {
  const result = runInstall("24.24.0")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.requests, ["https://openworklabs.com/openwork-cli.tar.gz"])
  assert.equal(result.versionOut, "0.1.0")
  assert.match(result.helpOut, /openwork auth login/)
  assert.match(result.helpOut, /openwork agents channel/)
})

installerTest("installer downloads checksum-verified Node 24.24.0 when system Node is unsupported", () => {
  const result = runInstall("24.15.0")
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(result.requests, [
    `${result.dist}/SHASUMS256.txt`,
    `${result.dist}/${result.tarball}`,
    "https://openworklabs.com/openwork-cli.tar.gz",
  ])
  assert.equal(result.versionOut, "0.1.0")
})

installerTest("installer aborts on a Node checksum mismatch before downloading the CLI", () => {
  const result = runInstall("24.22.0", { badChecksum: true })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /checksum mismatch/i)
  assert.equal(result.requests.includes("https://openworklabs.com/openwork-cli.tar.gz"), false)
})

installerTest("installer warns when an older openwork binary appears earlier on PATH", () => {
  const result = runInstall("24.24.0", { preShadow: true })
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /appears earlier on your PATH/)
})

installerTest("installer prints openwork literally without invoking the binary found on PATH", () => {
  const result = runInstall("24.24.0", { preShadow: true })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.decoyInvoked, false, "the installer invoked the PATH decoy")
  assert.match(result.stdout, /^Installing the OpenWork CLI \('openwork'\)\.$/m)
  assert.match(result.stdout, /^Installed 'openwork' into .+\/openwork$/m)
  assert.match(result.stdout, /^Put .+ first on your PATH \(or remove the older binary\) so 'openwork' runs this install:$/m)
})

test("installer script contains no backticks outside comments or command substitutions in echo messages", () => {
  const commands = script.split("\n").filter((line) => !line.trimStart().startsWith("#"))
  assert.deepEqual(commands.filter((line) => line.includes("`")), [])
  assert.deepEqual(commands.filter((line) => line.trimStart().startsWith("echo ") && line.includes("$(")), [])
})
