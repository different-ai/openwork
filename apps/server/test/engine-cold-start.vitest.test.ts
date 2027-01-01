import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createManagedOpencodeServer } from "../src/managed-opencode.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));

function child(exitDelayMs = 0) {
  const events = new EventEmitter();
  return Object.assign(events, {
    stdout: new EventEmitter(), stderr: new EventEmitter(),
    exitCode: null, signalCode: null,
    kill: vi.fn(() => {
      if (exitDelayMs) setTimeout(() => events.emit("exit", null, "SIGTERM"), exitDelayMs);
      else events.emit("exit", null, "SIGTERM");
      return true;
    }),
  });
}

const options = { cwd: "/workspace", port: 4321 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("OPENWORK_ENGINE_SPAWN_TIMEOUT_MS", undefined);
  spawn.mockReset().mockImplementation(() => child());
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

test("a silent cold start retries once in the same folder after the first engine exits", async () => {
  const first = child(500);
  spawn.mockReturnValueOnce(first);
  const ready = createManagedOpencodeServer(options);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(first.kill).toHaveBeenCalledWith("SIGTERM");
  expect(spawn).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(500);
  expect(spawn).toHaveBeenCalledTimes(2);
  expect(spawn.mock.calls[1][2].cwd).toBe(options.cwd);
  spawn.mock.results[1].value.stdout.emit("data", "opencode server listening on http://127.0.0.1:4321\n");
  const server = await ready;
  expect(server.isAlive()).toBe(true);
  await server.close();
});

test("two silent starts share the 90 second limit", async () => {
  const first = child(500);
  spawn.mockReturnValueOnce(first);
  const failed = expect(createManagedOpencodeServer(options)).rejects.toMatchObject({
    code: "ENGINE_START_TIMEOUT", configuredTimeoutMs: 60_000, effectiveTimeoutMs: 90_000, engineWaitMs: 90_000,
  });
  await vi.advanceTimersByTimeAsync(90_000);
  await failed;
  expect(spawn).toHaveBeenCalledTimes(2);
});

test.each(["output", "explicit", "configured"])("does not retry a timeout with %s", async (mode) => {
  if (mode === "configured") vi.stubEnv("OPENWORK_ENGINE_SPAWN_TIMEOUT_MS", "120000");
  const failed = expect(createManagedOpencodeServer({
    ...options, timeoutMs: mode === "explicit" ? 500 : undefined,
  })).rejects.toMatchObject({ code: "ENGINE_START_TIMEOUT" });
  if (mode === "output") spawn.mock.results[0].value.stderr.emit("data", "loading");
  await vi.advanceTimersByTimeAsync(120_000);
  await failed;
  expect(spawn).toHaveBeenCalledTimes(1);
});
