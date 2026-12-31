import { Play } from "lucide-react";
import { useCallback, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { enhanceNearViewport } from "@/components/markdown/near-viewport";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { MediaViewer } from "@/components/ui/media-viewer";

import type { LoadedMedia } from "./media-source";

export type MediaTile = { key: string; missingFileKey?: string; name: string; kind: "image" | "video"; load: (signal: AbortSignal, element?: Element) => Promise<LoadedMedia> };

type MediaTilesProps = { items: MediaTile[]; onOpen?: () => void };
type MediaPreview =
  | { status: "decoding"; source: LoadedMedia }
  | { status: "ready"; source: LoadedMedia; duration: string | null }
  | { status: "failed" };
type MediaRequest = { controller: AbortController; preview?: MediaPreview };

const INITIAL_TILES = 6;
const MAX_DOWNLOADS = 3;
const MAX_REMEMBERED = 500;
const missing = new Set<string>();

function rememberMissing(key: string | undefined, failed: boolean) {
  if (!key) return;
  missing.delete(key);
  if (failed) missing.add(key);
  const [oldest] = missing;
  if (oldest !== undefined && missing.size > MAX_REMEMBERED) missing.delete(oldest);
}

function formatDuration(value: number) {
  if (!Number.isFinite(value)) return null;
  const seconds = Math.max(0, Math.floor(value));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remainder = String(seconds % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${remainder}` : `${minutes}:${remainder}`;
}

function stopDetachedPreview(video: HTMLVideoElement | null) {
  if (!video) return;
  return () => {
    queueMicrotask(() => {
      if (video.isConnected) return;
      video.removeAttribute("src");
      video.load();
    });
  };
}

function createMediaQueue() {
  const requests = new Map<string, MediaRequest>();
  const listeners = new Set<() => void>();
  let published: ReadonlyMap<string, MediaPreview> = new Map();
  let pending = 0;
  let eligible: MediaTile[] = [];
  let grid: Element | undefined;

  function publish() {
    const previews = new Map<string, MediaPreview>();
    for (const [key, { preview }] of requests) {
      if (preview) previews.set(key, preview);
    }
    published = previews;
    listeners.forEach((listener) => listener());
  }

  function release(request: MediaRequest) {
    request.controller.abort();
    if (request.preview && request.preview.status !== "failed") request.preview.source.release();
  }

  function pump() {
    let active = pending;
    for (const { preview } of requests.values()) {
      if (preview?.status === "decoding" && /^https?:/i.test(preview.source.url)) active++;
    }
    for (const item of eligible) {
      if (active >= MAX_DOWNLOADS) break;
      if (requests.has(item.key)) continue;
      const request: MediaRequest = { controller: new AbortController() };
      requests.set(item.key, request);
      pending++;
      active++;
      const { signal } = request.controller;
      void Promise.resolve()
        .then(() => signal.aborted ? undefined : item.load(signal, grid))
        .then((source) => {
          if (!source) return;
          if (signal.aborted) {
            source.release();
            return;
          }
          request.preview = { status: "decoding", source };
          publish();
        }, () => {
          if (signal.aborted) return;
          rememberMissing(item.missingFileKey, true);
          request.preview = { status: "failed" };
          publish();
        })
        .finally(() => {
          pending--;
          pump();
        });
    }
  }

  function fail(key: string, source: LoadedMedia) {
    const request = requests.get(key);
    if (!request?.preview || request.preview.status === "failed" || request.preview.source !== source) return;
    release(request);
    rememberMissing(eligible.find((item) => item.key === key)?.missingFileKey, true);
    request.preview = { status: "failed" };
    publish();
    pump();
  }

  function dispose() {
    eligible = [];
    for (const request of requests.values()) release(request);
    requests.clear();
  }

  return {
    previews: () => published,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) dispose();
      };
    },
    update(items: MediaTile[], limit: number, element: Element) {
      grid = element;
      eligible = items.slice(0, limit);
      const keys = new Set(items.map((item) => item.key));
      let changed = published.size > 0 && requests.size === 0;
      for (const [key, request] of requests) {
        if (keys.has(key)) continue;
        requests.delete(key);
        release(request);
        if (request.preview) changed = true;
      }
      if (changed) publish();
      pump();
    },
    frame(key: string, source: LoadedMedia, { width, height, duration }: { width: number; height: number; duration: number }) {
      const request = requests.get(key);
      if (request?.preview?.status !== "decoding" || request.preview.source !== source) return;
      if (!(width > 0 && height > 0)) {
        fail(key, source);
        return;
      }
      rememberMissing(eligible.find((item) => item.key === key)?.missingFileKey, false);
      request.preview = { status: "ready", source, duration: formatDuration(duration) };
      publish();
      pump();
    },
    fail,
  };
}

function MediaTileRow({ items, onOpen }: MediaTilesProps) {
  const [near, setNear] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [queue] = useState(createMediaQueue);
  const previews = useSyncExternalStore(queue.subscribe, queue.previews);
  const limit = near ? expanded ? items.length : INITIAL_TILES : 0;
  const watchViewport = useCallback((root: HTMLDivElement | null) => root ? enhanceNearViewport([root], () => setNear(true)) : undefined, []);
  const syncQueue = useCallback((grid: HTMLDivElement | null) => { if (grid) queue.update(items, limit, grid); }, [items, limit, queue]);

  const tiles = items.flatMap((item, index) => {
    const preview = previews.get(item.key);
    return preview && preview.status !== "failed" ? [{ item, index, preview }] : [];
  });
  const waiting = (item: MediaTile, index: number) => {
    const status = previews.get(item.key)?.status;
    return (expanded || index < INITIAL_TILES) && status !== "ready" && status !== "failed" && !(item.missingFileKey && missing.has(item.missingFileKey));
  };
  const viewerItems = tiles.flatMap(({ item, preview }) => preview.status === "ready"
    ? [{ key: item.key, name: item.name, url: preview.source.url, loadOriginal: preview.source.loadOriginal, kind: item.kind }]
    : []);
  const viewerIndex = viewerItems.findIndex((item) => item.key === selectedKey);
  if (selectedKey !== null && viewerIndex === -1) setSelectedKey(null);
  const hasVisibleTiles = tiles.some(({ index, preview }) => preview.status === "ready" && (expanded || index < INITIAL_TILES));
  const more = items.length - INITIAL_TILES;
  const showMore = !expanded && more > 0;

  return (
    <div ref={watchViewport} data-openwork-media-tiles="" className="min-h-px w-full shrink-0">
      <div ref={syncQueue} className={cn("grid max-w-[40rem] grid-cols-[repeat(auto-fill,minmax(min(100%,10rem),1fr))] gap-2", (hasVisibleTiles || items.some(waiting)) && "pt-3")}>
        {items.map((item, index) => {
          const preview = previews.get(item.key);
          const placeholder = waiting(item, index) ? (
            <div key={`${item.key}:waiting`} data-openwork-media-waiting="" aria-hidden="true" className="w-full max-w-[13.333rem] min-w-0 overflow-hidden rounded-lg border border-border/70">
              <div className="aspect-video bg-muted" />
              <div className="truncate px-2 py-1 text-xs text-muted-foreground">{item.name}</div>
            </div>
          ) : null;
          if (!preview || preview.status === "failed") return placeholder;
          const { source } = preview;
          const ready = preview.status === "ready";
          const visible = ready && (expanded || index < INITIAL_TILES);
          return [placeholder,
            <Button
              key={item.key}
              type="button"
              variant="ghost"
              data-openwork-media-tile={visible ? "" : undefined}
              aria-label={t(item.kind === "video" ? "chat_media.play" : "chat_media.open", undefined, { name: item.name })}
              aria-haspopup="dialog"
              hidden={!visible}
              className="block h-auto w-full max-w-[13.333rem] min-w-0 overflow-hidden rounded-lg border-border/70 p-0 text-start transition-colors hover:border-border motion-reduce:transition-none"
              onClick={(event) => {
                if (!visible) return;
                event.currentTarget.focus();
                setSelectedKey(item.key);
                onOpen?.();
              }}
            >
              <span className="relative block aspect-video overflow-hidden bg-muted">
                {item.kind === "image" ? (
                  <img
                    src={source.url}
                    alt=""
                    decoding="async"
                    className="block size-full object-cover"
                    onLoad={({ currentTarget: image }) => queue.frame(item.key, source, { width: image.naturalWidth, height: image.naturalHeight, duration: Number.NaN })}
                    onError={() => queue.fail(item.key, source)}
                  />
                ) : <>
                  <video
                    ref={stopDetachedPreview}
                    src={source.url}
                    muted
                    playsInline
                    preload={source.url.startsWith("blob:") ? "auto" : "metadata"}
                    tabIndex={-1}
                    aria-hidden="true"
                    className="block size-full object-cover"
                    onLoadedData={({ currentTarget: video }) => queue.frame(item.key, source, { width: video.videoWidth, height: video.videoHeight, duration: video.duration })}
                    onError={() => queue.fail(item.key, source)}
                  />
                  <span className="absolute inset-0 grid place-items-center" aria-hidden="true">
                    <span className="grid size-9 place-items-center rounded-full bg-black/65 text-white">
                      <Play className="ms-0.5 size-4 fill-current" strokeWidth={1.5} />
                    </span>
                  </span>
                </>}
                {ready && preview.duration && (
                  <span className="absolute bottom-1.5 start-1.5 rounded-md bg-black/65 px-1.5 py-0.5 text-xs leading-none text-white tabular-nums">
                    {preview.duration}
                  </span>
                )}
              </span>
              <span className="block truncate px-2 py-1 text-xs font-normal text-muted-foreground" title={item.name}>
                {item.name}
              </span>
            </Button>,
          ];
        })}
      </div>
      {showMore && (
        <Button type="button" variant="ghost" size="xs" className="mt-1 text-muted-foreground" onClick={() => setExpanded(true)}>
          {t("chat_media.show_more", undefined, { count: more })}
        </Button>
      )}
      <MediaViewer
        items={viewerItems}
        index={viewerIndex === -1 ? null : viewerIndex}
        onIndexChange={(index) => setSelectedKey(index === null ? null : viewerItems[index]?.key ?? null)}
      />
    </div>
  );
}

export function MediaTiles(props: MediaTilesProps) {
  return props.items.length > 0 ? <MediaTileRow {...props} /> : null;
}
