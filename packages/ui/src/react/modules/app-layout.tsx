import type { PartProps } from "./part-contract"

export function appLayout({ slots }: PartProps<"app.layout">) {
  return <>{slots.navigation}{slots.main}</>
}
