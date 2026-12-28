import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { registerExtensionShortcuts, subscribeToExtensionKeys } from "./extension-shortcuts.mjs";
import { registerComputerTerminalIpc } from "./computer-terminal-host.mjs";

const chord = "CommandOrControl+Alt+Shift+U";

function fixture() {
  const main = new EventEmitter();
  const renderer = new EventEmitter();
  const handlers = new Map();
  const keys = new Map();
  const hits = [];
  const frame = { url: "file:///app/index.html#/chat", send: (name, ...args) => renderer.emit(name, {}, ...args) };
  const contents = Object.assign(new EventEmitter(), { mainFrame: frame });
  const event = { sender: contents, senderFrame: frame };
  const state = { active: true, quitting: false };
  const ipcMain = Object.assign(main, { handle: (name, handler) => handlers.set(name, handler) });
  const ipc = Object.assign(renderer, {
    invoke: async (name, ...args) => handlers.get(name)(event, ...args),
    send: (name, ...args) => main.emit(name, event, ...args),
  });
  const isTrusted = registerComputerTerminalIpc({
    ipcMain, getWindow: () => ({ webContents: contents, isDestroyed: () => false }),
    document: new URL("file:///app/index.html"),
  });
  const clear = registerExtensionShortcuts({
    ipcMain, isTrusted, isQuitting: () => state.quitting,
    assertActivation() { if (!state.active) throw new Error("Activation required"); },
    globalShortcut: {
      register(key, listener) {
        if (keys.has(key)) return false;
        keys.set(key, listener);
        return true;
      },
      unregister: key => keys.delete(key),
    },
  });
  const bind = (letters = ["U"]) => subscribeToExtensionKeys(ipc, letters, key => hits.push(key));
  return { hits, keys, bind, clear, event, contents, frame, state };
}

test("one trigger, repeat suppression, workspace replacement and stale releases", () => {
  const { hits, keys, bind, contents } = fixture();
  const release = bind();
  const previous = keys.get(chord);
  previous();
  previous();
  const close = bind();
  previous();
  release();
  contents.emit("did-start-navigation", { isSameDocument: true, isMainFrame: true });
  keys.get(chord)();
  close();
  assert.deepEqual(hits, ["U", "U"]);
  assert.equal(keys.size, 0);
  assert.equal(contents.listenerCount("destroyed"), 0);
});

test("one collision rolls back the set without unregistering another owner's shortcut", async () => {
  const { keys, hits, bind, clear } = fixture();
  const other = () => {};
  keys.set(chord, other);
  bind(["P", "U"]);
  await new Promise(resolve => setImmediate(resolve));
  clear();
  assert.deepEqual(hits, [null]);
  assert.deepEqual([...keys], [[chord, other]]);
});

test("only the active desktop document can claim a bounded list of letters", async () => {
  const { bind, keys, event, frame, hits, state } = fixture();
  for (const invalid of [["u"], ["Meta+P"], ["U", "U"], [..."ABCDEFGHI"], ["Enter"], []]) bind(invalid);
  event.senderFrame = { ...frame };
  bind();
  event.senderFrame = frame;
  frame.url = "file:///app/other.html";
  bind();
  frame.url = "file:///app/index.html";
  state.active = false;
  bind();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(hits, Array(9).fill(null));
  assert.equal(keys.size, 0);
});

test("navigation, loss of activation, replaced frame, exit and renderer loss invalidate queued triggers", () => {
  for (const change of [
    f => f.contents.emit("did-start-navigation", { isSameDocument: false, isMainFrame: true }),
    f => f.contents.emit("render-process-gone"),
    f => f.contents.emit("destroyed"),
    f => { f.state.active = false; },
    f => { f.contents.mainFrame = { ...f.frame }; },
    f => { f.state.quitting = true; },
    f => f.clear(),
  ]) {
    const f = fixture();
    f.bind();
    const fire = f.keys.get(chord);
    change(f);
    fire();
    assert.deepEqual(f.hits, []);
    assert.equal(f.keys.size, 0);
  }
});
