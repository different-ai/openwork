import type { PartProps } from "./part-contract"

export function sessionFrame({ slots }: PartProps<"session.frame">) {
  return <>{slots.panels}{slots.extensions}{slots.rail}</>
}
