import { Button } from "@base-ui/react/button";
import { listZipEntries } from "@openwork/workbook";
import { createViewerController, DocViewer, SlideView, useViewerState, type DocumentClient } from "@p10node/office-engine";
import "@p10node/office-engine/styles.css";
import { ChevronLeft, ChevronRight, Maximize, Minimize, Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { uiText } from "./ui-text";

export function officeSource(bytes: ArrayBuffer, filename: string) {
  const extension = /\.(docx|xlsx|pptx|potx)$/i.exec(filename)?.[1].toLowerCase();
  if (!extension) return null;
  const kind = extension === "potx" ? "pptx" : extension;
  const part = kind === "pptx" ? "ppt/presentation.xml" : kind === "xlsx" ? "xl/workbook.xml" : "word/document.xml";
  try {
    const entries = listZipEntries(new Uint8Array(bytes));
    if (!entries.some((entry) => entry.name === part)) return null;
    return { kind, src: new Blob([bytes]) };
  } catch {
    return null;
  }
}

export const reviewOptions = {
  editable: false,
  allowEdit: false,
  allowOpen: false,
  allowDownload: false,
  allowSave: false,
  fileMenu: false,
  comments: false,
  captureSelectAll: false,
  injectStyles: false,
  toolbar: false,
  thumbnails: true,
  zoom: "fit",
  theme: "auto",
} as const;

function blockExternalLink(event: MouseEvent) {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest("a[href]");
  if (!link || link.getAttribute("href")?.startsWith("#")) return;
  event.preventDefault();
  event.stopPropagation();
}

export function sheetZoomStep(percent: number, direction: number) {
  return Math.min(200, Math.max(50, percent + direction * 10));
}

function sheetPointerEvents(scale: number) {
  if (scale === 1) return {};
  const adjusted = new WeakSet<Event>();
  function unscale(event: MouseEvent) {
    if (!(event.target instanceof Element) || !(event.buttons & 1 || event.type === "mousedown")) return;
    const grid = event.target.closest(".de-grid-view");
    if (!grid) return;
    const { left, top } = grid.getBoundingClientRect();
    const native = event.nativeEvent;
    Object.defineProperties(native, {
      clientX: { configurable: true, value: left + (event.clientX - left) / scale },
      clientY: { configurable: true, value: top + (event.clientY - top) / scale },
    });
    adjusted.add(native);
  }
  function restore(event: MouseEvent) {
    if (!adjusted.delete(event.nativeEvent)) return;
    Reflect.deleteProperty(event.nativeEvent, "clientX");
    Reflect.deleteProperty(event.nativeEvent, "clientY");
  }
  return { onMouseDownCapture: unscale, onMouseMoveCapture: unscale, onMouseDown: restore, onMouseMove: restore };
}

function SlideThumbnail({ client, number, onFailure }: { client: DocumentClient; number: number; onFailure: () => void }) {
  const [model, setModel] = useState<ComponentProps<typeof SlideView>["model"]>();
  useEffect(() => {
    let active = true;
    client.call("pptx.slide", number - 1).then((slide) => {
      if (active) setModel(slide);
    }, () => {
      if (active && !client.closed) onFailure();
    });
    return () => { active = false; };
  }, [client, number, onFailure]);
  if (!model) return number;
  return (
    <div inert aria-hidden="true">
      <SlideView client={client} model={model} scale={Math.min(80 / model.w, 50 / model.h)} />
    </div>
  );
}

type ViewerProps = {
  bytes: ArrayBuffer;
  filename: string;
  children: ReactNode;
  onFailure: () => void;
};

export default function OfficeViewer({ bytes, filename, children, onFailure }: ViewerProps) {
  const source = useMemo(() => officeSource(bytes, filename), [bytes, filename]);
  const [controller] = useState(createViewerController);
  const { page, zoom } = useViewerState(controller);
  const [client, setClient] = useState<DocumentClient>();
  const root = useRef<HTMLDivElement>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [fullscreenError, setFullscreenError] = useState(false);
  const [percent, setPercent] = useState(100);
  const [slots, setSlots] = useState(0);
  useEffect(() => {
    if (!root.current || client?.kind !== "pptx") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSlots(width >= 720 || height < 420 || width < 288 ? 0 : width >= 480 ? 5 : 3);
    });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, [client]);
  const slides = page && page.count > 1 ? Math.min(slots, page.count) : 0;
  const first = page ? Math.max(1, Math.min(page.count - slides + 1, page.current - Math.floor(slides / 2))) : 1;
  const sheet = source?.kind === "xlsx";
  const pointerEvents = useMemo(() => sheetPointerEvents(percent / 100), [percent]);

  function changeZoom(direction: number) {
    if (sheet) setPercent((value) => direction === 0 ? 100 : sheetZoomStep(value, direction));
    else if (direction === 0) controller.setZoom("fit");
    else if (direction > 0) controller.zoomIn();
    else controller.zoomOut();
  }

  useEffect(() => {
    if (!source) return onFailure();
    if (!client) return;
    const { kind, info } = client;
    if (kind !== source.kind || info.imported || info.converted || info.from || info.pptx?.count === 0 || info.xlsx?.sheets.length === 0) {
      return onFailure();
    }
    const check = ({ error }: { error?: string }) => { if (error) onFailure(); };
    const offDocument = client.on("docx:done", check);
    const offSheet = client.on("xlsx:progress", check);
    return () => { offDocument(); offSheet(); };
  }, [client, source, onFailure]);

  useEffect(() => {
    const sync = () => setFullscreen(document.fullscreenElement === root.current);
    document.addEventListener("fullscreenchange", sync);
    return () => document.removeEventListener("fullscreenchange", sync);
  }, []);

  async function toggleFullscreen() {
    setFullscreenError(false);
    try {
      if (fullscreen) await document.exitFullscreen();
      else await root.current?.requestFullscreen();
    } catch {
      setFullscreenError(true);
    }
  }

  function navigate(event: KeyboardEvent) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.shiftKey && event.key !== "+") return;
    if ((!zoom && !sheet) || !(event.target instanceof Element)) return;
    if (event.target.closest("input, textarea, select, [contenteditable=true]")) return;
    if (event.key === "=" || event.key === "+") changeZoom(1);
    else if (event.key === "-") changeZoom(-1);
    else if (event.key === "0") changeZoom(0);
    else if (page && event.key === "Home") controller.gotoPage(1);
    else if (page && event.key === "End") controller.gotoPage(page.count);
    else if (page && (event.key === "ArrowLeft" || event.key === "PageUp" || (source?.kind === "pptx" && event.key === "ArrowUp"))) {
      controller.gotoPage(Math.max(1, page.current - 1));
    } else if (page && (event.key === "ArrowRight" || event.key === "PageDown" || (source?.kind === "pptx" && event.key === "ArrowDown"))) {
      controller.gotoPage(Math.min(page.count, page.current + 1));
    }
    else return;
    event.preventDefault();
  }

  const slideHeight = client?.info.pptx && zoom ? client.info.pptx.h * zoom.effective : 0;
  const unit = source?.kind === "pptx" ? "slide" : "page";
  const expand = fullscreen ? uiText("Exit fullscreen") : uiText("Enter fullscreen");
  return (
    <div className="oa-office-viewer" ref={root} onKeyDown={navigate}>
      <div className="oa-office-bar">
        {page && page.count > 0 && (
          <div role="group" aria-label={uiText(unit === "slide" ? "Slide navigation" : "Page navigation")}>
            <Button aria-label={uiText(unit === "slide" ? "Previous slide" : "Previous page")} disabled={page.current <= 1} onClick={() => controller.gotoPage(page.current - 1)}><ChevronLeft /></Button>
            <span aria-live="polite">{page.current} / {page.count}</span>
            <Button aria-label={uiText(unit === "slide" ? "Next slide" : "Next page")} disabled={page.current >= page.count} onClick={() => controller.gotoPage(page.current + 1)}><ChevronRight /></Button>
          </div>
        )}
        {sheet && (
          <div role="group" aria-label={uiText("Spreadsheet zoom")}>
            <Button aria-label={uiText("Zoom out")} title={uiText("Zoom out (−)")} disabled={percent <= 50} onClick={() => changeZoom(-1)}><Minus /></Button>
            <Button aria-label={uiText("Reset zoom, currently {percent}%", { percent })} title={uiText("Reset zoom (0)")} onClick={() => changeZoom(0)}>{percent}%</Button>
            <Button aria-label={uiText("Zoom in")} title={uiText("Zoom in (+)")} disabled={percent >= 200} onClick={() => changeZoom(1)}><Plus /></Button>
          </div>
        )}
        {children}
        {document.fullscreenEnabled && (
          <Button aria-label={expand} title={expand} onClick={toggleFullscreen}>{fullscreen ? <Minimize /> : <Maximize />}</Button>
        )}
        {fullscreenError && <span role="status">{uiText("Fullscreen unavailable")}</span>}
      </div>
      <div
        className="oa-office-canvas"
        style={slideHeight > 0 ? { maxHeight: Math.floor(3 * slideHeight) + 40, marginBlock: "auto" } : undefined}
        role="region"
        aria-label={uiText("Document preview")}
        tabIndex={sheet ? undefined : 0}
        {...pointerEvents}
        aria-busy={!client}
        onClickCapture={blockExternalLink}
        onAuxClickCapture={blockExternalLink}
        onContextMenuCapture={blockExternalLink}
      >
        {source && (
          <DocViewer
            {...reviewOptions}
            style={sheet ? { zoom: percent / 100 } : undefined}
            controller={controller}
            src={source.src}
            name={filename}
            onLoad={setClient}
            onError={onFailure}
          />
        )}
      </div>
      {client && slides > 0 && (
        <nav className="oa-office-strip" aria-label={uiText("Slide thumbnails")}>
          {Array.from({ length: slides }, (_, offset) => first + offset).map((number) => (
            <Button
              key={number}
              aria-label={uiText("Go to slide {number}", { number })}
              aria-current={page?.current === number ? "page" : undefined}
              onClick={() => controller.gotoPage(number)}
            >
              <SlideThumbnail client={client} number={number} onFailure={onFailure} />
            </Button>
          ))}
        </nav>
      )}
    </div>
  );
}
