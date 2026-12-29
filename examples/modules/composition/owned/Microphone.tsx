import type { MicrophoneProps } from "@openwork/ui/modules"

export function Microphone({ Button, Icon, title, disabled, start, buttonRef }: MicrophoneProps) {
  return (
    <Button buttonRef={buttonRef} label="Speak a note" title={title} onClick={start} disabled={disabled}>
      <Icon size={16} strokeWidth={1.5} />
      Speak a note
    </Button>
  )
}
