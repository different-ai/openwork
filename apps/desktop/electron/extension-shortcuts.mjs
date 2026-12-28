import { randomUUID } from "node:crypto";

const register = "openwork:extension-keys:register";
const release = "openwork:extension-keys:release";
const trigger = "openwork:extension-keys:trigger";

/** The preload owns the subscription. No command name, arguments or workspace cross this bridge. */
export function subscribeToExtensionKeys(ipc, letters, notify) {
  const id = randomUUID();
  const keys = new Set(letters);
  let active = true;
  const receive = (_event, owner, key) => {
    if (active && owner === id && keys.has(key)) notify(key);
  };
  const close = () => {
    if (!active) return;
    active = false;
    ipc.removeListener(trigger, receive);
    ipc.send(release, id);
  };
  ipc.on(trigger, receive);
  void ipc.invoke(register, id, letters).catch(() => false).then(ok => {
    if (active && ok !== true) {
      close();
      notify(null);
    }
  });
  return close;
}

export function registerExtensionShortcuts({ ipcMain, globalShortcut, isTrusted, assertActivation, isQuitting }) {
  let current = null;

  function clear() {
    if (!current) return;
    const { contents, dispose, navigation, chords } = current;
    current = null;
    contents.removeListener("did-start-navigation", navigation);
    contents.removeListener("render-process-gone", dispose);
    contents.removeListener("destroyed", dispose);
    for (const chord of chords) globalShortcut.unregister(chord);
  }

  ipcMain.on(release, (event, id) => {
    if (current && current.id === id && isTrusted(event) && event.senderFrame === current.frame) clear();
  });
  ipcMain.handle(register, (event, id, letters) => {
    if (isQuitting() || !isTrusted(event) || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)
      || !Array.isArray(letters) || !letters.length || letters.length > 8
      || !letters.every(letter => typeof letter === "string" && /^[A-Z]$/.test(letter))
      || new Set(letters).size !== letters.length) return false;
    assertActivation();
    clear();
    const { sender: contents, senderFrame: frame } = event;
    const dispose = () => { if (current === owner) clear(); };
    const navigation = ({ isSameDocument, isMainFrame }) => { if (isMainFrame && !isSameDocument) dispose(); };
    const owner = { id, contents, frame, chords: [], dispose, navigation };
    current = owner;
    contents.on("did-start-navigation", navigation);
    contents.once("render-process-gone", dispose);
    contents.once("destroyed", dispose);
    try {
      for (const letter of letters) {
        const chord = `CommandOrControl+Alt+Shift+${letter}`;
        let last = -Infinity;
        const ok = globalShortcut.register(chord, () => {
          if (current !== owner) return;
          try {
            if (isQuitting() || !isTrusted({ sender: contents, senderFrame: frame })) return dispose();
            assertActivation();
            const now = performance.now();
            const repeated = now - last < 600;
            last = now;
            if (!repeated) frame.send(trigger, id, letter);
          } catch {
            dispose();
          }
        });
        if (!ok) {
          dispose();
          return false;
        }
        owner.chords.push(chord);
      }
      return true;
    } catch {
      dispose();
      return false;
    }
  });
  return clear;
}
