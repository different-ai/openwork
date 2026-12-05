// Download facts come from the browser host, never from page text. Tracking
// leaves the existing save dialog and destination choice with the person.
export function createBrowserDownloads() {
  const entries = [];
  return {
    track(item) {
      const entry = { filename: item.getFilename(), state: "in_progress" };
      entries.push(entry);
      if (entries.length > 20) entries.shift();
      item.once("done", (_event, state) => {
        entry.state = state;
        // Interrupted and cancelled items do not establish a saved file.
        if (state === "completed") {
          const savedPath = item.getSavePath();
          if (savedPath) entry.path = savedPath;
        }
      });
    },
    list() { return entries.map(entry => ({ ...entry })); },
  };
}
