import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "bun:test";
import { createManagedOpencodeServer, type ManagedOpencodeServer } from "../src/managed-opencode.js";

const temporaryDirectories: string[] = [];
const servers: ManagedOpencodeServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("managed OpenCode startup output", () => {
  for (const startupLine of [
    "opencode server listening on http://127.0.0.1:1234",
    "server listening on http://127.0.0.1:1234",
  ]) {
    test(`accepts ${startupLine}`, async () => {
      const directory = await mkdtemp(join(tmpdir(), "openwork-managed-opencode-"));
      temporaryDirectories.push(directory);
      const binary = join(directory, "opencode");
      await writeFile(binary, `#!/usr/bin/env node\nprocess.stdout.write(${JSON.stringify(startupLine)} + "\\n");\nsetInterval(() => {}, 1000);\n`);
      await chmod(binary, 0o700);

      const server = await createManagedOpencodeServer({ bin: binary, cwd: directory });
      servers.push(server);
      expect(server.url).toBe("http://127.0.0.1:1234");
    });
  }
});
