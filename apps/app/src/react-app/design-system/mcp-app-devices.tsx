import { useCallback, useContext, useState, useSyncExternalStore } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { observePreferences, preferences, setPreferences, type Preference } from "@/react-app/kernel/mcp-app-media"
import { McpAppDeviceContext, type Device, type MediaView } from "@/components/chat/mcp-app-origin"

const choices = [["ask", "Ask every time"], ["allow", "Always allow"], ["block", "Always block"]] as const

export function ConnectionDeviceSettings({ connectionId }: { connectionId: string }) {
  const key = useContext(McpAppDeviceContext)?.storageKey(connectionId, true)
  return key
    ? <DeviceSettings storageKey={key} devices={["microphone", "camera"]} />
    : null
}

export function DeviceSettings({ storageKey, devices }: { storageKey: string; devices: Device[] }) {
  const [error, setError] = useState(false)
  const subscribe = useCallback((notify: () => void) => observePreferences(storageKey, notify), [storageKey])
  const saved = {
    microphone: useSyncExternalStore(subscribe, () => preferences(storageKey).microphone ?? "ask"),
    camera: useSyncExternalStore(subscribe, () => preferences(storageKey).camera ?? "ask"),
  }
  const choose = (device: Device, value: Preference) => setError(!setPreferences(storageKey, { ...preferences(storageKey), [device]: value }))
  return (
    <details className="text-xs text-muted-foreground">
      <summary className="cursor-pointer">App permissions</summary>
      {devices.map(device => (
        <fieldset key={device} className="mt-2 flex flex-wrap gap-1">
          <legend className="mb-1 capitalize">{device}</legend>
          {choices.map(([value, label]) => {
            const selected = saved[device] === value
            return <Button type="button" size="xs" key={value} variant={selected ? "secondary" : "ghost"}
              aria-pressed={selected} onClick={() => choose(device, value)}>{label}</Button>
          })}
        </fieldset>
      ))}
      <Button type="button" size="xs" variant="link" className="px-0" onClick={() => setError(!setPreferences(storageKey, {}))}>Reset permissions</Button>
      {error && <p role="alert">Couldn’t save permissions on this device.</p>}
    </details>
  )
}

export function AppDevices({ name, state, storageKey, devices }: {
  name: string; state: MediaView | null; storageKey: string; devices: Device[]
}) {
  return <div className="mt-2 flex flex-col gap-1 text-xs">
    {state?.prompt && <Dialog open onOpenChange={open => { if (!open) state.answer("deny") }}>
      <DialogContent>
        <DialogTitle className="pe-9 break-words">Allow <bdi>{name}</bdi> to use your {state.prompt.join(" and ")}?</DialogTitle>
        <DialogDescription>This app can receive live {state.prompt.map(d => d === "camera" ? "video" : "audio").join(" and ")} until you stop sharing or close the view.</DialogDescription>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="outline" onClick={() => state.answer("deny")}>Don’t allow</Button>
          <Button onClick={() => state.answer("once")}>Allow once</Button>
          <Button variant="outline" onClick={() => state.answer("allow")}>Always allow</Button>
          <Button variant="ghost" onClick={() => state.answer("block")}>Always block</Button>
        </div>
      </DialogContent>
    </Dialog>}
    {state && state.active.length > 0 && <div role="status" className="flex items-center gap-2">
      <span>Sharing {state.active.join(" and ")} with <bdi>{name}</bdi></span>
      <Button type="button" size="xs" variant="outline" onClick={state.stop}>Stop sharing</Button>
    </div>}
    {state?.error && <p role="status">{state.error}</p>}
    <DeviceSettings storageKey={storageKey} devices={devices} />
  </div>
}
