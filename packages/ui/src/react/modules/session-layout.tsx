import type { PartProps } from "./part-contract"

export function sessionLayout({ slots }: PartProps<"session.layout">) {
  return <>{slots.transcript}{slots.composer}</>
}
