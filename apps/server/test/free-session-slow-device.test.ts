import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { DESKTOP_FREE_SESSION_HEADER, DESKTOP_FREE_STATUS_PATH } from "@openwork/free-auto";
import { DesktopFreeSession } from "../src/free-auto/desktop-session.js";

const body = new Uint8Array();
const member = "Bearer fixture-member";

function slowDesktop(t: TestContext) {
  const ready = Promise.withResolvers<void>();
  const counts = { identities: 0, sessions: 0 };
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    counts.sessions++;
    init.signal?.throwIfAborted();
    if (counts.sessions === 1) return Response.json({ error: { code: "session_pow_required", bits: 0, rounds: 1 } }, { status: 400 });
    await ready.promise;
    init.signal?.throwIfAborted();
    return Response.json({ token: `session-${counts.sessions}`, expiresAt: Date.now() + 60_000 });
  });
  const session = new DesktopFreeSession({
    identity: async () => { counts.identities++; return { machineId: "a".repeat(64) }; },
    sign: async () => "proof",
  }, "https://gateway.test");
  const headers = (signal: AbortSignal, who: string | null = member) => session.headers(who, DESKTOP_FREE_STATUS_PATH, "GET", body, signal);
  return { session, headers, counts, finish: ready.resolve };
}

test("a session that outlasts one request is reused by the next", async t => {
  const desktop = slowDesktop(t);
  const first = new AbortController();
  const waiting = desktop.headers(first.signal);
  first.abort(new Error("timed out"));
  await assert.rejects(waiting, /timed out/);
  const joined = desktop.headers(new AbortController().signal);
  desktop.finish();
  assert.equal((await joined)[DESKTOP_FREE_SESSION_HEADER], "session-2");
  assert.equal((await desktop.headers(new AbortController().signal))[DESKTOP_FREE_SESSION_HEADER], "session-2");
  assert.equal(desktop.counts.identities, 1);
});

test("closing or changing account stops the work instead of reusing it", async t => {
  const desktop = slowDesktop(t);
  const waiting = desktop.headers(new AbortController().signal);
  const other = desktop.headers(new AbortController().signal, "Bearer fixture-other");
  await assert.rejects(waiting, /session closed/);
  desktop.session.close();
  await assert.rejects(other, /session closed/);
  desktop.finish();
});
