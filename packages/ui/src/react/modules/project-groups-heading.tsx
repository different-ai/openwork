import type { PartProps } from "./part-contract"

export function projectGroupsHeading({ label, Icon, expanded, invoke }: PartProps<"sidebar.projects.groups.heading">) {
  if (!label) return null
  return (
    <button type="button" className="text-[11px] font-light text-muted-foreground flex items-center gap-1 hover:text-foreground"
      aria-expanded={expanded} onClick={invoke}>
      {label}
      <Icon aria-hidden="true" className={`size-3! shrink-0 text-muted-foreground transition-transform duration-150 ease-out motion-reduce:transition-none ${
        expanded ? "rotate-90" : "rtl:rotate-180"
      }`} />
    </button>
  )
}
