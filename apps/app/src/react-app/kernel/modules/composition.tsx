import { Component, createContext, use, type ReactNode } from "react";
import type { ActionButtonProps, AppIdentity, ClientApp, Composition, Glyph, Icon, PageProps } from "@openwork/ui/modules";
import { AudioLines, MapPinned, Mic, NotebookPen, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";

export type SourceUI = {
  invalidItemLink?: boolean;
  resolved: Composition;
  apps: readonly AppIdentity[];
  app: ClientApp;
  revision: string;
  instance: string;
  review?(): void;
  select(id: string): void;
  locked: boolean;
  current(): boolean;
  mounted(source: string): boolean;
  updates: readonly string[];
  waiting(source: string): boolean;
  open(source: string, notify: () => void): () => void;
  update(source: string): void;
  report(id: string, active: boolean): void;
  props(source: string, id: string): PageProps;
  speech?: { key: string; name: string; transcribe(signal: AbortSignal, audio?: Blob): Promise<{ text: string }> };
};
export const SourceProblem = createContext<string | null>(null);
export function useSourceProblem() { return use(SourceProblem); }
export const SourceContext = createContext<SourceUI | null>(null);
export function useSourceUI() { return use(SourceContext); }

export function glyph(icon: Icon | undefined, fallback: Glyph = Mic): Glyph {
  return !icon ? fallback : typeof icon === "string"
    ? { mic: Mic, waveform: AudioLines, notebook: NotebookPen, map: MapPinned, add: Plus }[icon] ?? fallback
    : icon;
}
export function SourceButton({ buttonRef, onClick, label, title, disabled, compact, children }: ActionButtonProps) {
  return <Button ref={buttonRef} type="button" size={compact ? "icon" : "sm"} variant="secondary"
    aria-label={label} title={title} disabled={disabled} onClick={onClick}>{children}</Button>;
}
export class SourceBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (!this.state.failed) return this.props.children;
    return this.props.fallback ?? <p role="alert" className="p-3 text-sm text-muted-foreground">This component failed to open. Review the app to turn it off.</p>;
  }
}
