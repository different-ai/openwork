import type { PartProps } from "./part-contract"

export function appNavigation({ slots }: PartProps<"app.layout.navigation">) {
  return slots.content
}
