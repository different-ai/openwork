import assert from "node:assert/strict";
import { test } from "node:test";
import { loadComputerSettings } from "./computer-settings-request";

function stalled(signal: AbortSignal) {
  return new Promise<never>((_, reject) => {
    const guard = setTimeout(() => reject(new Error("Request did not stop")), 1000);
    signal.addEventListener("abort", () => {
      clearTimeout(guard);
      reject(signal.reason);
    }, { once: true });
  });
}

test("a stalled read gives a retryable error even with query cancellation attached", async () => {
  await assert.rejects(loadComputerSettings(new AbortController().signal, stalled, 10), /too long to load/);
});

test("leaving computer settings cancels without reporting a timeout", async () => {
  const query = new AbortController();
  const read = loadComputerSettings(query.signal, stalled);
  query.abort();
  await assert.rejects(read, { name: "AbortError" });
});
