import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WIDTH = 480;
const MIN_HEIGHT = 220;
const MAX_HEIGHT = 520;
const MAC_SHEET_FRAME_INSET = 32;

export function createEnterpriseActivationConfirmWindow({ BrowserWindow, ipcMain, nativeTheme }) {
  return async (window, view) => {
    const id = randomUUID();
    const nonce = randomUUID();
    const channels = [];
    let sheet;
    let timeout;
    let settled = false;
    let shown = false;
    let delivered = false;
    let finish;
    let measure;
    const outcome = new Promise((resolve) => {
      finish = (status) => {
        if (settled) return;
        settled = true;
        resolve({ status });
      };
    });
    const measured = new Promise((resolve) => { measure = resolve; });
    const onParentClosed = () => finish("unavailable");
    try {
      if (!window || window.isDestroyed?.()) return { status: "unavailable" };
      window.once?.("closed", onParentClosed);
      const snapshot = Object.freeze({
        ...view,
        rows: Object.freeze(view.rows.map((row) => Object.freeze({ ...row }))),
      });
      sheet = new BrowserWindow({
        parent: window,
        modal: true,
        show: false,
        width: WIDTH,
        height: MIN_HEIGHT,
        useContentSize: true,
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        frame: false,
        transparent: false,
        backgroundColor: nativeTheme.shouldUseDarkColors ? "#18191b" : "#fcfcfd",
        title: snapshot.heading,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          spellcheck: false,
          preload: join(__dirname, "enterprise-activation-confirm-preload.cjs"),
        },
      });
      const contents = sheet.webContents;
      contents.on("will-navigate", (event) => event.preventDefault());
      contents.setWindowOpenHandler(() => ({ action: "deny" }));
      contents.on("before-input-event", (event, input) => {
        if (input.type === "keyDown" && input.key === "Escape") {
          event.preventDefault();
          finish("declined");
        }
      });
      contents.once("render-process-gone", () => finish("unavailable"));
      sheet.once("closed", () => finish(window.isDestroyed?.() ? "unavailable" : "declined"));

      const handleOnce = (action, accepts, run) => {
        const channel = `enterprise-activation-confirm:${id}:${action}`;
        const arm = () => ipcMain.handleOnce(channel, (event, ...args) => {
          if (settled) return false;
          if (!contents.mainFrame || event.sender !== contents || event.senderFrame !== contents.mainFrame || !accepts(...args)) {
            arm();
            return false;
          }
          return run(...args);
        });
        arm();
        channels.push(channel);
      };
      handleOnce("view", () => true, () => {
        delivered = true;
        return { view: snapshot, nonce };
      });
      handleOnce("resize", (token, height) => delivered && token === nonce && Number.isSafeInteger(height), (_token, height) => {
        measure(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, height)));
        return true;
      });
      handleOnce("decision", (token, status) => shown && token === nonce && (status === "approved" || status === "declined"), (_token, status) => {
        finish(status);
        return true;
      });
      timeout = setTimeout(() => finish("unavailable"), 10_000);
      const loaded = sheet.loadFile(join(__dirname, "enterprise-activation-confirm.html"), { query: { id } });
      void Promise.all([loaded, measured]).then(([, height]) => {
        if (settled) return;
        if (window.isDestroyed?.()) {
          finish("unavailable");
          return;
        }
        const frameInset = process.platform === "darwin" ? MAC_SHEET_FRAME_INSET : 0;
        sheet.setContentSize(WIDTH, height + frameInset);
        shown = true;
        sheet.show();
        clearTimeout(timeout);
      }).catch(() => finish("unavailable"));
      return await outcome;
    } catch {
      return { status: "unavailable" };
    } finally {
      settled = true;
      clearTimeout(timeout);
      window?.removeListener?.("closed", onParentClosed);
      for (const channel of channels) ipcMain.removeHandler(channel);
      if (sheet && !sheet.isDestroyed()) sheet.destroy();
    }
  };
}
