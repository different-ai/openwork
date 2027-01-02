/**
 * Show a window created with `show: false` once it has painted.
 *
 * On Linux, Wayland with software rendering never gives an unshown window a
 * frame, so it never paints and `ready-to-show` never fires. There the window
 * is also shown when its page has loaded, whichever comes first.
 *
 * @param {import("electron").BrowserWindow} window
 * @param {() => void} show
 * @param {NodeJS.Platform} [platform]
 */
export function showWhenReady(window, show, platform = process.platform) {
  let shown = false;
  const showOnce = () => {
    if (shown || window.isDestroyed()) return;
    shown = true;
    show();
  };
  window.once("ready-to-show", showOnce);
  if (platform === "linux") window.webContents.once("did-finish-load", showOnce);
}
