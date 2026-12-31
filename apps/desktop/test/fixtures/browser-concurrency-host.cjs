const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("browser", {
  selectTab: (id) => ipcRenderer.invoke("openwork:browser:selectTab", id),
  phonePasskeys: (enabled) => ipcRenderer.invoke("openwork:browser:setPhonePasskeysEnabled", enabled),
  claimDraft: (id) => ipcRenderer.invoke("openwork:browser:claimDraftTabs", id),
  refreshWebsiteRules: () => ipcRenderer.invoke("openwork:browser:setAgentPermissionRules", []),
  selectSession: (id) => ipcRenderer.invoke("openwork:browser:setVisibleSession", id),
  show: (id) => ipcRenderer.invoke("openwork:browser:show", { x: 40, y: 40, width: 540, height: 400 }, id),
  resize: (width) => ipcRenderer.invoke("openwork:browser:bounds", { x: 40, y: 40, width, height: 400 }),
  hide: () => ipcRenderer.invoke("openwork:browser:hide"),
  state: () => ipcRenderer.invoke("openwork:browser:state"),
  size: (id, key) => ipcRenderer.invoke("openwork:browser:setTabPageSize", id, key),
  startTurn: (id) => ipcRenderer.invoke("openwork:browser:startAgentTurn", id),
  endTurn: (id) => ipcRenderer.invoke("openwork:browser:endAgentTurn", id),
  createTab: (url, id) => ipcRenderer.invoke("openwork:browser:createTab", url, id),
  restore: (id, owner) => ipcRenderer.invoke("openwork:browser:restoreTab", id, owner),
  release: (id, owner) => ipcRenderer.invoke("openwork:browser:releaseTab", id, owner),
  closeSession: (id) => ipcRenderer.invoke("openwork:browser:closeSessionTabs", id),
});
