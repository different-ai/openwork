import type { MicrophoneProps } from "./contract"

export function Microphone({ Button, Icon, label, title, disabled, busy, status, showLabel, start, buttonRef }: MicrophoneProps) {
  return (
    <Button buttonRef={buttonRef} label={label} title={title} onClick={start} disabled={disabled} busy={busy} compact={!showLabel}>
      {status ?? <Icon size={16} strokeWidth={1.5} />}
      {showLabel && "Dictate"}
    </Button>
  )
}
