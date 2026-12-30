import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { test } from "node:test"
import { pathToFileURL } from "node:url"

test("the native runner executes a pipeline in a host directory with spaces and returns the shell status", async () => {
  const root = process.env.OPENWORK_TEST_RUNNER_DIR
    ? pathToFileURL(resolve(process.env.OPENWORK_TEST_RUNNER_DIR, "package.json"))
    : new URL("../package.json", import.meta.url)
  const { runChatCommand }: typeof import("../src/terminal/chat.mjs") =
    await import(new URL("src/terminal/chat.mjs", root).href)
  using home = mkdtempDisposableSync(join(tmpdir(), "native-runner-"))
  const workdir = "build files"
  const directory = join(home.path, workdir)
  mkdirSync(directory)
  const marker = randomUUID()
  writeFileSync(join(directory, "input file.txt"), `skip\nkeep:${marker}\n`)
  const command = process.platform === "win32"
    ? 'type "input file.txt" | findstr keep > "output file.txt" && type "output file.txt" && exit /b 7'
    : 'cat "input file.txt" | grep keep > "output file.txt" && cat "output file.txt" && exit 7'
  const job = { command, workdir, id: randomUUID(), timeoutMs: 10_000, expiresAt: Date.now() + 15_000 }
  const result = await runChatCommand(job, home.path, AbortSignal.timeout(15_000))
  assert.equal(result.id, job.id)
  assert.equal(result.exitCode, 7)
  assert.equal(result.truncated, false)
  assert.equal(result.output.trim(), `keep:${marker}`)
  assert.equal(readFileSync(join(directory, "output file.txt"), "utf8").trim(), `keep:${marker}`)
})
