import { spawn } from "node:child_process";

// A private MessagePort per request: samples never go to a shared event bus.
// The helper only accepts a fresh, single-application system picker selection.
export function applicationAudio({ getWindow, document, helper, supported, launch = spawn }) {
  let busy = false;
  return (event) => {
    const win = getWindow();
    const { sender, senderFrame: frame, ports } = event;
    const [port] = ports;
    const url = frame && URL.parse(frame.url);
    if (ports.length !== 1 || !supported || busy || !win || sender !== win.webContents || !frame || frame !== sender.mainFrame
      || !document || !url || url.protocol !== document.protocol || url.host !== document.host
      || (url.protocol === "file:" ? url.pathname !== document.pathname : !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))
      || !win.isFocused() || !sender.isFocused()) {
      for (const rejected of ports) rejected.close();
      return;
    }
    let child;
    try {
      child = launch(helper, ["--application-audio"], {
        stdio: ["pipe", "pipe", "ignore"], env: { HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
      });
    } catch { port.close(); return; }
    busy = true;
    let ended = false, ready = false, waiting = false;
    const cancel = () => finish("ended");
    const navigate = (_event, _url, inPlace, main) => { if (main && !inPlace) cancel(); };
    const deadline = setTimeout(cancel, 90_000);
    function finish(status) {
      if (ended) return;
      busy = false;
      ended = true;
      clearTimeout(deadline);
      sender.off("destroyed", cancel);
      sender.off("render-process-gone", cancel);
      sender.off("did-start-navigation", navigate);
      child.stdin.end();
      child.kill();
      port.postMessage(status);
      port.close();
    }
    sender.once("destroyed", cancel);
    sender.once("render-process-gone", cancel);
    sender.on("did-start-navigation", navigate);
    port.once("close", cancel);
    port.on("message", ({ data }) => {
      if (data !== "next" || !waiting || ended) return;
      waiting = false;
      child.stdout.resume();
    });
    port.start();
    child.stdin.on("error", () => {});
    child.once("error", () => finish("failed"));
    child.once("exit", code => finish(ready ? "ended" : code === 2 ? "cancelled" : "failed"));
    child.stdout.on("error", () => finish("failed"));
    child.stdout.on("data", bytes => {
      if (ended) return;
      if (!ready) {
        if (bytes[0] !== 1) return finish("failed");
        ready = true;
        clearTimeout(deadline);
        port.postMessage("ready");
        bytes = bytes.subarray(1);
      }
      if (!bytes.length) return;
      // Bound queued IPC even if the renderer stops consuming.
      child.stdout.pause();
      waiting = true;
      port.postMessage(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
    });
  };
}
