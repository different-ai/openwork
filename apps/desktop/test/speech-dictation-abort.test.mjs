import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";

import { createSpeechDictation, SPEECH_DICTATION_EVENT } from "../electron/native-dictation.mjs";

function createFakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.killed = false;
  child.kill = () => {
    child.killed = true;
    return true;
  };
  return child;
}

test("abort immediately clears active session so rapid repress starts a fresh helper and ignores late stdout", async () => {
  const children = [];
  const sentEvents = [];
  const mainFrame = {};
  const sender = Object.assign(new EventEmitter(), {
    mainFrame,
    isFocused: () => true,
    isDestroyed: () => false,
    send: (channel, payload) => {
      if (channel === SPEECH_DICTATION_EVENT) sentEvents.push(payload);
    },
  });
  const window = {
    webContents: sender,
    isFocused: () => true,
  };
  const event = { sender, senderFrame: mainFrame };

  const speech = createSpeechDictation({
    platform: "darwin",
    helperPath: "/fake/helper",
    infoPlist: "/fake/Info.plist",
    exists: () => true,
    readText: () => "<key>NSSpeechRecognitionUsageDescription</key>",
    env: { HOME: "/tmp", TMPDIR: "/tmp" },
    spawnHelper: () => {
      const child = createFakeChild();
      children.push(child);
      return child;
    },
  });

  assert.equal(speech.mode(), "local");
  assert.deepEqual(speech.start(event, window, "req-1", "en-US"), { ok: true });
  assert.equal(children.length, 1);

  const first = children[0];
  let firstStdinEnded = false;
  first.stdin.once("finish", () => { firstStdinEnded = true; });

  assert.equal(speech.abort(event, "req-1"), true);
  assert.equal(speech.abort(event, "req-1"), false);

  // Rapid repress before the aborted child exits must succeed immediately.
  assert.deepEqual(speech.start(event, window, "req-2", "en-US"), { ok: true });
  assert.equal(children.length, 2);

  const second = children[1];

  // Late stdout and exit from the aborted first child must be ignored and must not clear the second session.
  first.stdout.write(`${JSON.stringify({ type: "ready" })}\n`);
  first.stdout.write(`${JSON.stringify({ type: "result", segments: ["stale words"] })}\n`);
  first.emit("exit", 0, null);

  // Active second child events still arrive and stop/abort still own req-2.
  second.stdout.write(`${JSON.stringify({ type: "ready" })}\n`);
  second.stdout.write(`${JSON.stringify({ type: "result", segments: ["fresh words"] })}\n`);

  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(firstStdinEnded, true);
  assert.deepEqual(sentEvents, [
    { id: "req-2", type: "ready" },
    { id: "req-2", type: "result", segments: ["fresh words"] },
  ]);

  let stopWritten = "";
  second.stdin.on("data", (chunk) => { stopWritten += chunk.toString("utf8"); });
  assert.equal(speech.stop(event, "req-2"), true);
  assert.equal(stopWritten, "stop\n");

  second.stdout.write(`${JSON.stringify({ type: "end" })}\n`);
  second.emit("exit", 0, null);
  await new Promise((resolve) => setImmediate(resolve));
});
