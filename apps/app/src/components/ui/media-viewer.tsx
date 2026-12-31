import { useCallback, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, XIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { t } from "@/i18n";

export type MediaViewerItem = { key: string; name: string; url: string; kind: "image" | "video"; file?: string; loadOriginal?: (signal: AbortSignal) => Promise<Blob> };

function savable(url: string) {
  return /^(?:blob|data):/i.test(url) || new URL(url, window.location.href).origin === window.location.origin;
}

export function MediaViewer({ items, index, onIndexChange }: {
  items: MediaViewerItem[];
  index: number | null;
  onIndexChange: (index: number | null) => void;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const selected = index === null ? undefined : items[index];

  const load = selected?.loadOriginal;
  const [original, setOriginal] = useState<{ load: typeof load; url: string | null } | null>(null);
  const full = load ? original?.load === load ? original.url : undefined : selected?.url;
  const item = full && load && selected ? { ...selected, url: full } : selected;
  const showOriginal = useCallback((image: HTMLImageElement | null) => {
    if (!image || !load) return;
    const controller = new AbortController();
    let url: string | undefined;
    void load(controller.signal).then((blob) => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setOriginal({ load, url });
    }, () => {
      if (!controller.signal.aborted) setOriginal({ load, url: null });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
      setOriginal(null);
    };
  }, [load]);

  function handleKeyDown(event: KeyboardEvent) {
    if (
      index === null || event.defaultPrevented ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      event.target instanceof HTMLVideoElement
    ) return;

    const offset = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
    const nextIndex = index + offset;
    if (offset === 0 || nextIndex < 0 || nextIndex >= items.length) return;

    event.preventDefault();
    onIndexChange(nextIndex);
  }

  const open = item !== undefined;
  const listenBeforeFocusArrives = (popup: HTMLDivElement | null) => {
    popupRef.current = popup;
    document.addEventListener("keydown", handleKeyDown, true);
    return () => {
      popupRef.current = null;
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) onIndexChange(null); }}>
      <DialogContent
        ref={listenBeforeFocusArrives}
        tabIndex={-1}
        initialFocus={popupRef}
        showCloseButton={false}
        data-openwork-media-viewer=""
        className="flex max-h-[95dvh] w-auto max-w-[95vw] flex-col gap-3 overflow-y-auto p-4 max-lg:mx-auto lg:w-max lg:max-w-[95vw]"
      >
        {item && index !== null ? (
          <>
            <div className="flex min-w-0 shrink-0 items-center justify-between gap-3">
              <DialogTitle className="min-w-0 truncate text-sm leading-normal" title={item.name}>
                {item.name}
              </DialogTitle>
              <div className="flex shrink-0 items-center gap-1">
                {full && savable(full) ? (
                  <Button variant="ghost" size="icon-sm" nativeButton={false} aria-label={t("chat_media.download", undefined, { name: item.name })} render={<a href={item.url} download={item.file ?? item.name} />}>
                    <DownloadIcon strokeWidth={1.5} />
                  </Button>
                ) : null}
                <DialogClose render={<Button type="button" variant="ghost" size="icon-sm" aria-label={t("common.close")} />}>
                  <XIcon strokeWidth={1.5} />
                </DialogClose>
              </div>
            </div>
            {item.kind === "video" ? (
              <video
                key={item.key}
                src={item.url}
                aria-label={item.name}
                controls
                playsInline
                autoPlay
                className="block max-h-[min(80dvh,calc(100dvh-8rem))] w-full shrink-0 rounded-xl bg-black object-contain"
              />
            ) : (
              <img
                key={item.key}
                ref={showOriginal}
                src={item.url}
                alt={item.name}
                className="mx-auto block h-auto max-h-[min(80dvh,calc(100dvh-8rem))] w-auto max-w-full shrink-0 rounded-xl object-contain"
              />
            )}
            {full === null ? <span role="status">{t("file_actions.preview_unavailable")}</span> : null}
            {items.length > 1 ? (
              <div className="flex shrink-0 items-center justify-center gap-3">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("chat_media.previous")}
                  aria-keyshortcuts="ArrowLeft"
                  disabled={index === 0}
                  onClick={() => onIndexChange(index - 1)}
                >
                  <ChevronLeftIcon strokeWidth={1.5} />
                </Button>
                <span className="text-sm text-muted-foreground tabular-nums" aria-live="polite">
                  {t("chat_media.position", undefined, { current: index + 1, total: items.length })}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("chat_media.next")}
                  aria-keyshortcuts="ArrowRight"
                  disabled={index === items.length - 1}
                  onClick={() => onIndexChange(index + 1)}
                >
                  <ChevronRightIcon strokeWidth={1.5} />
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
