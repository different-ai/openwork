import assert from "node:assert/strict";
import { test } from "node:test";
import { createLocalComputerAdapter } from "./computer-local.mjs";

for (const { platform, osRelease, detail } of [
  { platform: "linux", osRelease: "6.1.0", detail: "Computer Use is not supported on Linux." },
  { platform: "darwin", osRelease: "22.6.0", detail: "This Mac requires macOS 14 or later for Computer Use." },
  { platform: "freebsd", osRelease: "14.0.0", detail: "Computer Use is not supported on this operating system." },
]) {
  test(`local Computer Use reports why ${platform} ${osRelease} is unsupported`, async () => {
    const fileExists = test.mock.fn(() => false);
    const adapter = createLocalComputerAdapter({ platform, osRelease, fileExists });

    assert.deepEqual(await adapter.readiness(), { readiness: "unsupported", detail });
    await assert.rejects(adapter.connect(), { message: detail });
    assert.equal(fileExists.mock.callCount(), 0);
  });
}
