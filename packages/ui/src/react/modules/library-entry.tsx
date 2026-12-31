import type { PartProps } from "./part-contract"

export function libraryEntry({ slots, kind }: PartProps<"library.inventory.entry">) {
  return (
    <div data-skill={kind === "skill" || kind === "command" || kind === "agent"} className="group flex h-10 data-[skill=true]:h-auto data-[skill=true]:min-h-10 data-[skill=true]:px-2 data-[skill=true]:py-1.5 w-full items-center gap-1.5 rounded-lg ps-1 hover:bg-dls-hover/60 focus-within:bg-dls-hover/60" data-library-integrated-row>
      {slots.details}
      {slots.badge}
      {slots.actions}
    </div>
  )
}
