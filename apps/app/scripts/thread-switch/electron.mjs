import { app, BrowserWindow, session } from "electron";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { run } from "./measure.mjs";

const profile = mkdtempSync(join(tmpdir(), "ow-switch-"));
app.setPath("userData", profile);
setTimeout(() => app.exit(2), 600000);
app
  .whenReady()
  .then(async () => {
    const hidden = process.env.HIDDEN === "1";
    if (hidden) app.dock?.hide();
    const isolated = session.fromPartition("benchmark");
    const window = new BrowserWindow({
      show: !hidden,
      width: 1280,
      height: 850,
      useContentSize: true,
      webPreferences: { session: isolated, sandbox: true, backgroundThrottling: false },
    });
    const debug = window.webContents.debugger;
    await window.loadURL("about:blank");

    debug.attach("1.3");
    try {
      if (hidden) await debug.sendCommand("Emulation.setFocusEmulationEnabled", { enabled: true });
      await run(
        (method, params) => debug.sendCommand(method, params ?? {}),
        (origin) => {
          isolated.webRequest.onBeforeRequest((request, answer) => {
            const url = new URL(request.url);
            answer({ cancel: url.origin !== origin && !["data:", "blob:", "about:"].includes(url.protocol) });
          });
        },
        () =>
          app.getAppMetrics().find((item) => item.pid === window.webContents.getOSProcessId())?.memory.workingSetSize,
      );
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    } finally {
      window.destroy();
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
      app.exit(process.exitCode || 0);
    }
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
