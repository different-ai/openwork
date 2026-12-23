import * as React from "react";

import { canFloat, openFloatingWindow } from "@/react-app/infra/floating-window";

type FloatingWindowOptions = {
  title: string;
  width: number;
  height: number;
  onClosed: () => void;
};

export function useFloatingWindow(name: string, open: boolean, { title, width, height, onClosed }: FloatingWindowOptions): HTMLElement | null {
  const [container, setContainer] = React.useState<HTMLElement | null>(null);
  const closed = React.useEffectEvent(onClosed);
  const size = React.useRef({ width, height, title });
  size.current = { width, height, title };

  React.useLayoutEffect(() => {
    if (!open) return;
    const dispose = openFloatingWindow({ ...size.current, name, onReady: setContainer, onClosed: () => {
      setContainer(null);
      closed();
    } });
    if (!dispose) {
      closed();
      return;
    }
    return () => {
      dispose();
      setContainer(null);
    };
  }, [open, name]);

  React.useEffect(() => {
    if (container) container.ownerDocument.title = title;
  }, [container, title]);

  return container;
}

export function useScreenFullscreen(doc: Document | null, active: boolean, onExit: () => void) {
  const exit = React.useEffectEvent(onExit);
  React.useEffect(() => {
    if (!doc || !active || !canFloat()) return;
    const root = doc.documentElement;
    let entered = false;
    const change = () => {
      if (doc.fullscreenElement === root) entered = true;
      else if (entered) { entered = false; exit(); }
    };
    doc.addEventListener("fullscreenchange", change);
    if (!doc.fullscreenElement) void root.requestFullscreen?.().catch(() => undefined);
    return () => {
      doc.removeEventListener("fullscreenchange", change);
      if (doc.fullscreenElement === root) void doc.exitFullscreen().catch(() => undefined);
    };
  }, [doc, active]);
}
