import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createIncomingSandbox } from "../src/computers/incoming-sandbox.js";
import { translateComputerInput } from "../src/computers/input.js";
import { computerToolCallSchema } from "@openwork/types/den/computers";
import { computersFixture } from "./fixtures/computers.js";

test("a memory-heavy background job outlives the foreground deadline and leaves the Computer usable", {
  skip: process.env.MICROSANDBOX_LIVE !== "1", timeout: 210_000,
}, async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "sandbox-job-")));
  const sandbox = createIncomingSandbox(computersFixture(root), { admit: async () => true });
  t.after(async () => { await sandbox.close(); await rm(root, { recursive: true, force: true }); });
  const shell = async (command: string, background = false) => {
    const input = translateComputerInput("shell", { command, background }, "/shared");
    const call = computerToolCallSchema.parse({ tool: "shell", input });
    const result = await sandbox.run(call, [], t.signal, "b".repeat(64));
    assert.equal(result.metadata.exitCode, 0, result.content[0]?.text);
    return result.content[0]!.text.trim();
  };
  t.diagnostic(await shell("nproc; free -m; grep oom_kill /proc/vmstat"));
  const launch = await shell(`set -e
awk 'BEGIN { for (i=1;i<=600;i++) a[i]=sprintf("%01048576d",i); print length(a[600]) }'
sleep 123
printf '%s' "render complete" > result.txt
exit 17`, true);
  const job = launch.match(/\/tmp\/openwork-job\.[a-zA-Z0-9]+/)?.[0];
  assert.ok(job, launch);
  assert.equal(await shell(`test ! -e ${job}/exit && pwd`), "/shared");
  await delay(123_000, undefined, { signal: t.signal });
  await shell(`for i in $(seq 1 20); do test -s ${job}/exit && exit 0; sleep 1; done; exit 1`);
  assert.equal(await shell(`cat ${job}/log`), "1048576");
  assert.equal(await shell(`cat ${job}/exit`), "17");
  assert.equal(await shell("cat result.txt"), "render complete");
  assert.equal(await shell("grep oom_kill /proc/vmstat"), "oom_kill 0");
});
