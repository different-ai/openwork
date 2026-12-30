import type { PartProps } from "./part-contract"

type NativeStyle = {
  testId?: string
  mergeClassName?: (base: string) => string
}

export function providerRow({ label, slots, audience, scope, testId, mergeClassName }: PartProps<"settings.providers.row"> & NativeStyle) {
  if (audience) {
    return (
      <div data-testid={testId} data-provider-scope={scope} className="flex min-h-12 items-center gap-3 px-4 py-2">
        {slots.tile}
        <div className="flex min-w-0 flex-1 flex-col gap-x-3 @md/settings:flex-row @md/settings:items-center @md/settings:justify-between">
          <span className="truncate font-medium" title={label}>{label}</span>
          <span className="min-w-0 break-words text-muted-foreground">{slots.status}{slots.usage}</span>
        </div>
        {slots.actions}
      </div>
    )
  }
  const base = "flex min-h-16 flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3"
  return (
    <div className={mergeClassName?.(base) ?? base} data-testid={testId} data-provider-scope={scope}>
      <div className="flex min-w-0 flex-1 basis-44 items-center gap-3">
        {slots.tile}
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium text-dls-text">{label}</span>
            {slots.status}
            {slots.usage}
          </div>
          {slots.meta}
        </div>
      </div>
      {slots.aside ? <div className="hidden shrink-0 items-center gap-1.5 text-xs text-muted-foreground sm:flex">{slots.aside}</div> : null}
      {slots.actions ? <div className="ml-auto flex shrink-0 items-center gap-1">{slots.actions}</div> : null}
    </div>
  )
}
