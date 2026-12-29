import type { PartProps } from "./part-contract"

export function libraryEntry({ slots }: PartProps<"library.inventory.entry">) {
  return (
    <div className="group flex h-[52px] w-full items-center gap-3" data-library-integrated-row>
      {slots.details}
      {slots.badge}
      {slots.actions}
    </div>
  )
}
