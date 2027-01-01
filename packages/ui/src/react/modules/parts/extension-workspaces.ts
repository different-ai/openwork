export type Parts = {
  "app.workspace.memberLink.back": { label: string }
  "app.workspace.memberLink.copy": { label: string; title: string; disabled: boolean; copied: boolean; invoke: () => void }
  "app.workspace.memberLink.open": { label: string }
  "app.workspace.memberLink.manual": { label: string }
  "app.workspace.sharing.panel": { label: string }
  "app.workspace.sharing.open": { label: string; disabled: boolean }
  "app.workspace.sharing.person": { label: string }
  "app.workspace.sharing.item": { label: string }
  "app.workspace.sharing.check": { label: string; disabled: boolean }
  /** @preserve */
  "app.workspace.sharing.report": {}
  "app.workspace.sharing.role": { label: string }
  /** @preserve */
  "app.workspace.sharing.apply": { disabled: boolean }
  /** @preserve */
  "app.workspace.sharing.remove": { disabled: boolean }
  "app.workspace.sharing.assistant": { label: string }
  /** @preserve */
  "app.workspace.sharing.limit": { disabled: boolean }
  "app.workspace.guest.review": { label: string }
  "app.workspace.guest.preview": { label: string; disabled: boolean }
  /** @preserve */
  "app.workspace.guest.summary": {}
  /** @preserve */
  "app.workspace.guest.record": {}
  /** @preserve */
  "app.workspace.guest.confirm": { disabled: boolean }
  "app.workspace.guest.cancel": { label: string; disabled: boolean }
}
