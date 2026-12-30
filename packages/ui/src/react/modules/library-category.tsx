import type { PartProps } from "./part-contract"

export function libraryCategory({ label, selected, guided, invoke }: PartProps<"library.toolbar.categories.item">) {
  return (
    <button type="button" aria-pressed={selected} onClick={invoke}
      className={guided
        ? "h-7 rounded-md px-2.5 text-xs text-muted-foreground transition-colors duration-150 ease-out hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-sm motion-reduce:transition-none"
        : `inline-flex h-7 items-center rounded-full px-3 text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
          selected
            ? "bg-foreground text-background"
            : "bg-dls-hover text-dls-text hover:bg-dls-border/60"
        }`}
    >
      {label}
    </button>
  )
}
