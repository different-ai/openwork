// Electron 44+ emits `select-client-certificate` with `webContents === null`
// for background `net.fetch` / `net.request` calls and auto-selects the first
// matching platform certificate when unhandled (electron/electron#52162).
// Decline for null-WebContents requests so background traffic never silently
// discloses an ambient client identity; leave WebContents-backed requests
// (BrowserWindow / WebContentsView) unchanged.
export function handleSelectClientCertificate(event, webContents, _url, _certificateList, callback) {
  if (webContents != null) return;
  event.preventDefault();
  callback();
}

export function installClientCertificateHandler(app) {
  app.on("select-client-certificate", handleSelectClientCertificate);
}
