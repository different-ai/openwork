import { isLocalBackend, verifyExtensionRelease } from "@openwork/types/extensions"
import {
  LOCAL_BACKEND_CONNECT_CHANNEL, LOCAL_BACKEND_DISABLE_CHANNEL, LOCAL_BACKEND_ENABLE_CHANNEL,
  LOCAL_BACKEND_REGISTER_CHANNEL, LOCAL_BACKEND_STATUS_CHANNEL, LOCAL_BACKEND_SYNC_CHANNEL,
} from "./channels.mjs"

export {
  LOCAL_BACKEND_CONNECT_CHANNEL, LOCAL_BACKEND_DISABLE_CHANNEL, LOCAL_BACKEND_ENABLE_CHANNEL,
  LOCAL_BACKEND_REGISTER_CHANNEL, LOCAL_BACKEND_STATUS_CHANNEL, LOCAL_BACKEND_SYNC_CHANNEL,
}

export function registerLocalBackendIpc({ ipcMain, supervisor, isMainFrame, confirmEnable }) {
  function requireMainFrame(event) {
    if (!isMainFrame(event)) throw new Error("Local backend access requires the main OpenWork window.")
  }

  ipcMain.handle(LOCAL_BACKEND_SYNC_CHANNEL, (event, payload) => {
    requireMainFrame(event)
    supervisor.syncSession(payload)
    return { ok: true }
  })

  ipcMain.handle(LOCAL_BACKEND_STATUS_CHANNEL, (event, scope) => {
    requireMainFrame(event)
    return supervisor.status(scope)
  })

  ipcMain.handle(LOCAL_BACKEND_REGISTER_CHANNEL, async (event, payload) => {
    requireMainFrame(event)
    return await supervisor.registerRelease(payload)
  })

  ipcMain.handle(LOCAL_BACKEND_ENABLE_CHANNEL, async (event, payload) => {
    requireMainFrame(event)
    const verified = await verifyExtensionRelease(payload?.release, payload?.provider?.digest)
    if (!isLocalBackend(verified.backend)) throw new Error("Release does not declare a local backend.")
    const existing = supervisor.status({
      organizationId: payload.organizationId,
      memberId: payload.memberId,
      providerId: payload.provider.id,
      digest: payload.provider.digest,
    })
    const wantsAgentTools = Boolean(payload?.agentTools && verified.backend.local.agentTools?.length)
    if (!existing.granted || (wantsAgentTools && !existing.agentTools)) {
      if (typeof confirmEnable !== "function") throw new Error("Local backend approval handler is unavailable.")
      const approved = await confirmEnable({
        release: verified,
        agentTools: wantsAgentTools,
        programs: verified.backend.local.programs ?? [],
      })
      if (approved !== true) {
        return { ...existing, cancelled: true }
      }
    }
    return await supervisor.enable({
      organizationId: payload.organizationId,
      memberId: payload.memberId,
      provider: payload.provider,
      release: verified,
      agentTools: wantsAgentTools,
    })
  })

  ipcMain.handle(LOCAL_BACKEND_DISABLE_CHANNEL, (event, scope) => {
    requireMainFrame(event)
    return supervisor.disable(scope)
  })

  ipcMain.on(LOCAL_BACKEND_CONNECT_CHANNEL, (event, payload) => {
    const [port] = event.ports
    if (!port || event.ports.length !== 1 || !isMainFrame(event) || !payload || typeof payload !== "object") {
      for (const rejected of event.ports) rejected.close()
      return
    }
    void supervisor.attachPort({
      port,
      organizationId: payload.organizationId,
      memberId: payload.memberId,
      consumer: payload.consumer,
      provider: payload.provider,
      permissions: payload.permissions,
      allowSelf: Boolean(payload.allowSelf),
    }).catch(() => {
      try { port.close() } catch {}
    })
  })
}
