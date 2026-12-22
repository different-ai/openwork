import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../sandbox-image.mjs", import.meta.url));

test("a Cloud image preview uses the runtime Dockerfile and stops before any provider operation", { skip: process.platform === "win32" }, async t => {
  const dir = await mkdtemp(join(tmpdir(), "image-preview-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(join(dir, "docker"), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
  await writeFile(join(dir, "daytona"), "#!/bin/sh\nexit 97\n", { mode: 0o755 });
  const config = join(dir, "unused.env");
  await writeFile(config, "exit 98\n");
  const output = execFileSync(process.execPath, [script, "cloud"], {
    env: { PATH: `${dir}:${process.env.PATH}`, DAYTONA_ENV_FILE: config, OPENWORK_GIT_SHA: "fixture" }, encoding: "utf8",
  });
  assert.match(output, /buildx build --platform linux\/amd64 -t openwork-daytona-snapshot:preview/);
  assert.match(output, /den-worker-runtime\/Dockerfile\.daytona-snapshot/);
  assert.match(output, /Built openwork-daytona-snapshot:preview locally/);
});
