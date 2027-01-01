import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { applicationAudio } from "./application-audio.mjs";

function fixture() {
  const url = "file:///app/index.html";
  const frame = { url };
  const sender = Object.assign(new EventEmitter(), { mainFrame: frame, isFocused: () => true });
  const win = { webContents: sender, isFocused: () => true };
  const sent = [];
  let launches = 0, killed = 0;
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), kill: () => { killed++; } });
  const handler = applicationAudio({ getWindow: () => win, document: new URL(url), helper: "test-helper", supported: true,
    launch(file, args, options) {
      launches++;
      assert.equal(file, "test-helper");
      assert.deepEqual(args, ["--application-audio"]);
      assert.deepEqual(Object.keys(options.env), ["HOME", "TMPDIR"]);
      return child;
    },
  });
  function open(change = {}) {
    const port = Object.assign(new EventEmitter(), { closed: false, start() {}, close() { this.closed = true; }, postMessage: data => sent.push(data) });
    handler({ sender, senderFrame: frame, ports: [port], ...change });
    return port;
  }
  return { open, win, frame, child, sender, sent, launches: () => launches, killed: () => killed };
}

test("only the focused shell document can present a picker, never a guest or subframe", () => {
  const f = fixture();
  assert.ok(f.open({ senderFrame: { ...f.frame } }).closed);
  assert.ok(f.open({ sender: {} }).closed);
  f.frame.url = "file:///elsewhere.html";
  assert.ok(f.open().closed);
  f.frame.url = "file:///app/index.html";
  f.win.isFocused = () => false;
  assert.ok(f.open().closed);
  assert.equal(f.launches(), 0);
});

test("a private port receives only its own audio and navigation or closure tears it down", () => {
  const f = fixture();
  const port = f.open();
  assert.ok(f.open().closed);
  f.child.stdout.write(Buffer.from([1, 0, 1, 2, 3]));
  assert.equal(f.sent[0], "ready");
  assert.deepEqual([...new Uint8Array(f.sent[1])], [0, 1, 2, 3]);
  assert.ok(f.child.stdout.isPaused());
  port.emit("message", { data: "next" });
  assert.ok(!f.child.stdout.isPaused());
  f.sender.emit("did-start-navigation", {}, "", true, true);
  assert.equal(f.killed(), 0);
  f.sender.emit("did-start-navigation", {}, "", false, true);
  port.emit("close");
  assert.equal(f.killed(), 1);
  assert.ok(port.closed);
  assert.equal(f.sender.listenerCount("destroyed"), 0);
});

test("picker cancellation and renderer loss close without a fallback source", () => {
  for (const action of ["cancel", "crash", "close"]) {
    const f = fixture();
    const port = f.open();
    if (action === "cancel") f.child.emit("exit", 2);
    if (action === "crash") f.sender.emit("render-process-gone");
    if (action === "close") port.emit("close");
    assert.ok(port.closed);
    assert.deepEqual(f.sent, [action === "cancel" ? "cancelled" : "ended"]);
    assert.equal(f.launches(), 1);
    assert.equal(f.killed(), 1);
  }
});
