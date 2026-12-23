const { contextBridge, ipcRenderer } = require("electron");

const id = new URLSearchParams(location.search).get("id");
if (process.isMainFrame && /^[0-9a-f-]{36}$/.test(id)) {
  const channel = (action) => `enterprise-activation-confirm:${id}:${action}`;
  let nonce;
  contextBridge.exposeInMainWorld("enterpriseConfirmation", {
    load: async () => {
      const response = await ipcRenderer.invoke(channel("view"));
      nonce = response.nonce;
      return response.view;
    },
    resize: (height) => ipcRenderer.invoke(channel("resize"), nonce, height),
    decide: (status) => ipcRenderer.invoke(channel("decision"), nonce, status),
  });
}
