const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("createTestTab", (url, sessionId) => ipcRenderer.invoke("openwork:browser:createTab", url, sessionId));
