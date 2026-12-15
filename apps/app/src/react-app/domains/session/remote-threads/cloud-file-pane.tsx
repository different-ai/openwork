import { lazy, Suspense, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { RefreshCw, X } from "lucide-react"
import { DenApiError } from "@/app/lib/den"
import { Button } from "@/components/ui/button"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import type { OpenTarget } from "../artifacts/open-target"
import { HTMLPreview, MarkdownPreview, PlainText, PreviewError, PreviewLoading } from "../artifacts/preview"
import type { useCloudChatComputerSelection } from "./cloud-chat-computer-picker"
import { runnablePage } from "./cloud-page"

const ArtifactCodeView = lazy(() => import("../artifacts/artifact-code-view").then(module => ({ default: module.ArtifactCodeView })))

type Selection = ReturnType<typeof useCloudChatComputerSelection>
type View = "preview" | "code"
const views: { value: View; label: string }[] = [{ value: "preview", label: "Preview" }, { value: "code", label: "Code" }]
const isView = (value: unknown): value is View => value === "preview" || value === "code"
const rendered = (target: OpenTarget) => target.preview === "html" || target.preview === "markdown"

export function CloudFilePane({ selection, target, onClose }: { selection: Selection; target: OpenTarget; onClose: () => void }) {
  const [view, setView] = useState<View>("preview")
  const cache = useQueryClient()
  const access = selection.target
  const binding = selection.binding.data
  const revision = binding?.computerId ? binding.revision : null
  const key = ["den", "cloud-chat-file", access?.org ?? null, access?.scope ?? null, access?.sessionId ?? null, revision, target.value]
  const file = useQuery({
    queryKey: key,
    enabled: Boolean(access && revision),
    retry: false,
    networkMode: "always",
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (!access || !revision) throw new Error("Choose a computer for this chat to open its files.")
      const read = (path: string) => access.client.readCloudChatFile(access.org, access.sessionId, { path, revision }, signal)
      const source = await read(target.value)
      const page = target.preview === "html" ? await runnablePage(source.content, source.path, async path => (await read(path)).content) : null
      return { ...source, page }
    },
  })
  const showsPreview = rendered(target) && view === "preview"
  const message = !access || !revision ? "Choose a computer for this chat to open its files."
    : file.error instanceof DenApiError && file.error.message && file.error.message !== file.error.code ? file.error.message
    : "Couldn’t open this file from the computer. Try again."
  return (
    <TooltipProvider>
      <section aria-label={`Preview of ${target.name}`} data-cloud-file-pane={target.value} className="flex h-full min-h-0 min-w-0 flex-col bg-background">
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pe-2 ps-3">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <h3 className="min-w-0 truncate text-sm font-medium text-foreground" title={file.data?.path ?? target.value}>{target.name}</h3>
            {binding?.label ? <span className="shrink-0 truncate text-xs text-muted-foreground">on {binding.label}</span> : null}
          </div>
          {rendered(target) ? (
            <ToggleGroup value={[view]} onValueChange={values => { if (isView(values[0])) setView(values[0]) }} variant="segmented" spacing={0.5} size="xs" aria-label="File view">
              {views.map(option => <ToggleGroupItem key={option.value} value={option.value} data-testid={`cloud-file-view-${option.value}`}>{option.label}</ToggleGroupItem>)}
            </ToggleGroup>
          ) : null}
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Reload file" disabled={file.isFetching || !revision}
              onClick={() => void cache.invalidateQueries({ queryKey: key, exact: true })}><RefreshCw className={file.isFetching ? "animate-spin" : undefined} /></Button>} />
            <TooltipContent>Reload from the computer</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger render={<Button variant="ghost" size="icon-sm" aria-label="Close preview" onClick={onClose}><X /></Button>} />
            <TooltipContent>Close preview</TooltipContent>
          </Tooltip>
        </div>
        <div className="min-h-0 min-w-0 flex-1 overflow-hidden">
          {!access || !revision || file.isError ? <PreviewError message={message} />
            : !file.data ? <PreviewLoading />
            : showsPreview && target.preview === "html" ? <HTMLPreview type="text" title={target.name} content={file.data.page ?? file.data.content} />
            : showsPreview ? <MarkdownPreview content={file.data.content} />
            : target.preview === "text" ? <PlainText content={file.data.content} />
            : <Suspense fallback={<PreviewLoading />}><ArtifactCodeView name={target.name} path={file.data.path} content={file.data.content} /></Suspense>}
        </div>
      </section>
    </TooltipProvider>
  )
}
