import { useCallback, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";

import { DenApiError, isDenSessionSnapshotCurrent, readDenSettings } from "@/app/lib/den";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { getVerifiedDenIdentity } from "@/react-app/kernel/den-auth-context";
import { PublicPart } from "@/react-app/kernel/modules/public-part";
import { terminalApi } from "./computer-terminal-api";

const POLL_MS = 200;
const REQUEST_TIMEOUT_MS = 4_000;
const INPUT_CHUNK_SIZE = 4_096;
const MAX_PENDING_INPUT = 8 * INPUT_CHUNK_SIZE;
const pendingDetach = new Map<string, Promise<void>>();

type Size = { cols: number; rows: number };
type Action =
  | { action?: undefined }
  | ({ action: "open" | "resize" } & Size)
  | { action: "input"; data: string }
  | { action: "close" | "detach" };

const statuses = {
  opening: "Connecting…",
  attached: "Connected",
  ending: "Ending terminal…",
  endRequested: "End requested",
  stopped: "This computer stopped sharing its terminal.",
  unavailable: "Couldn't open the terminal. Check that the computer is still sharing and use its current access code.",
  disconnected: "Terminal disconnected. Detach and reopen it to check what ran.",
  unconfirmed: "Couldn't confirm the terminal ended. Detach and reopen it to check.",
};
type Status = keyof typeof statuses;

export function ComputerTerminalViewer({ computerId, code, label, onClose }: {
  computerId: string; code: string; label: string; onClose: () => void;
}) {
  const [status, setStatus] = useState<Status>("opening");
  const [inputFull, setInputFull] = useState(false);
  const viewportRef = useRef<HTMLDivElement>(null);
  const endTerminal = useRef<(() => void) | null>(null);
  const dismiss = useRef(onClose);
  dismiss.current = onClose;

  const attachViewport = useCallback((viewport: HTMLDivElement | null) => {
    if (!viewport) return;
    viewportRef.current = viewport;
    const settings = readDenSettings();
    const identity = getVerifiedDenIdentity();
    const previousDetach = Promise.resolve(pendingDetach.get(computerId));
    const style = getComputedStyle(viewport);
    const terminal = new Terminal({
      disableStdin: true,
      fontFamily: style.fontFamily || "monospace",
      fontSize: 13,
      logLevel: "off",
      minimumContrastRatio: 4.5,
      screenReaderMode: true,
      theme: { background: style.backgroundColor, foreground: style.color, cursor: style.color },
    });
    const fitter = new FitAddon();
    terminal.loadAddon(fitter);
    terminal.open(viewport);

    let phase: Status = "opening";
    let disposed = false;
    let shouldDetach = false;
    let after = 0;
    let input = "";
    let sentSize: Size | undefined;
    let inFlight: Promise<void> | undefined;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;
    setStatus(phase);
    setInputFull(false);

    function updateStatus(next: Status) {
      phase = next;
      terminal.options.disableStdin = next !== "attached";
      setStatus(next);
    }

    function requireCurrentSession() {
      if (getVerifiedDenIdentity() !== identity || !isDenSessionSnapshotCurrent(settings)) {
        throw new DenApiError(401, "terminal_scope_changed", "Your sign-in or organization changed.");
      }
    }

    async function exchange(action: Action) {
      requireCurrentSession();
      const reply = await terminalApi.exchange({ computerId, code, after, ...action }, AbortSignal.timeout(REQUEST_TIMEOUT_MS));
      requireCurrentSession();
      return reply;
    }

    async function perform(action: Action) {
      if (action.action === "open") shouldDetach = true;
      if (action.action === "open" || action.action === "resize") sentSize = { cols: action.cols, rows: action.rows };
      try {
        const result = await exchange(action);
        shouldDetach = action.action !== "close" && result.attached;
        if (disposed) return;
        if (action.action === "open") updateStatus(result.attached ? "attached" : "unavailable");
        for (const chunk of result.output) {
          if (chunk.seq <= after) continue;
          terminal.write(chunk.data);
          after = chunk.seq;
        }
        if (action.action === "close") updateStatus("endRequested");
        else if (!result.attached && action.action !== "open") updateStatus("disconnected");
      } catch (error) {
        if (error instanceof DenApiError && [400, 401, 403, 404, 410].includes(error.status)) shouldDetach = false;
        if (disposed) return;
        if (error instanceof DenApiError && error.status === 410) updateStatus("stopped");
        else updateStatus(phase === "ending" ? "unconfirmed" : phase === "opening" ? "unavailable" : "disconnected");
        input = "";
      }
    }

    function send(action: Action = {}) {
      if (disposed || inFlight) return;
      clearTimeout(pollTimer);
      inFlight = perform(action);
      void inFlight.then(() => {
        inFlight = undefined;
        if (disposed) return;
        if (phase === "endRequested") dismiss.current();
        else flush();
      });
    }

    function flush() {
      if (disposed || inFlight) return;
      if (phase === "ending") {
        send({ action: "close" });
        return;
      }
      if (phase !== "attached") return;
      const { cols, rows } = terminal;
      if (cols !== sentSize?.cols || rows !== sentSize.rows) {
        send({ action: "resize", cols, rows });
      } else if (input) {
        let length = Math.min(input.length, INPUT_CHUNK_SIZE);
        const splitsSurrogatePair = length < input.length && /[\uD800-\uDBFF]/.test(input[length - 1]);
        if (splitsSurrogatePair) length--;
        const data = input.slice(0, length);
        input = input.slice(length);
        send({ action: "input", data });
      } else {
        clearTimeout(pollTimer);
        pollTimer = setTimeout(send, POLL_MS);
      }
    }

    const dataListener = terminal.onData((data) => {
      if (disposed || phase !== "attached") return;
      if (input.length + data.length > MAX_PENDING_INPUT) {
        setInputFull(true);
        return;
      }
      input += data;
      setInputFull(false);
      flush();
    });
    function fit() {
      const size = fitter.proposeDimensions();
      if (size && Number.isInteger(size.cols) && Number.isInteger(size.rows)) {
        terminal.resize(Math.max(20, Math.min(500, size.cols)), Math.max(5, Math.min(200, size.rows)));
        flush();
      }
    }
    const observer = new ResizeObserver(fit);
    observer.observe(viewport);
    fit();

    terminal.attachCustomKeyEventHandler((event) => {
      if (event.type !== "keydown" || !event.ctrlKey || event.altKey || event.metaKey || event.key !== "]") return true;
      event.preventDefault();
      if (phase !== "ending") dismiss.current();
      return false;
    });
    endTerminal.current = () => {
      if (phase !== "attached") return;
      input = "";
      updateStatus("ending");
      flush();
    };
    void previousDetach.then(() => {
      if (!disposed) send({ action: "open", cols: terminal.cols, rows: terminal.rows });
    });

    return () => {
      disposed = true;
      viewportRef.current = null;
      endTerminal.current = null;
      clearTimeout(pollTimer);
      observer.disconnect();
      dataListener.dispose();
      terminal.dispose();
      input = "";
      const detach = (inFlight ?? previousDetach).then(async () => {
        if (shouldDetach) await exchange({ action: "detach" }).catch(() => {});
      });
      pendingDetach.set(computerId, detach);
      void detach.then(() => {
        if (pendingDetach.get(computerId) === detach) pendingDetach.delete(computerId);
      });
    };
  }, [computerId, code]);

  const ending = status === "ending";
  const failed = status === "unavailable" || status === "disconnected" || status === "unconfirmed";
  return (
    <PublicPart path="settings.devices.terminals.viewer" value={{}}>
      <Dialog open onOpenChange={(open, details) => {
        if (open) return;
        const target = details.event.target;
        const escapeInTerminal = status === "attached" && details.reason === "escape-key"
          && target instanceof Node && viewportRef.current?.contains(target);
        if (ending || escapeInTerminal) {
          details.cancel();
          return;
        }
        onClose();
      }}>
        <DialogContent showCloseButton={false} className="h-[min(80dvh,45rem)] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 p-4 lg:max-w-4xl">
          <DialogTitle className="truncate">Terminal on {label}</DialogTitle>
          <div className="min-h-0 overflow-hidden rounded-lg bg-muted p-2">
            <div ref={attachViewport} dir="ltr" className="h-full bg-muted font-mono text-foreground [&_.xterm]:h-full [&_.xterm-viewport]:!bg-transparent" />
          </div>
          <DialogFooter className="m-0 items-center justify-between gap-3 border-none bg-transparent p-0 sm:justify-between">
            <PublicPart path="settings.devices.terminals.viewer.status" value={{}}>
              <span role={failed ? "alert" : "status"} className={failed ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                {status === "attached" && inputFull ? "Input buffer full. Wait or try a smaller paste." : statuses[status]}
              </span>
            </PublicPart>
            <div className="flex shrink-0 items-center gap-2">
              <PublicPart path="settings.devices.terminals.viewer.end" value={{ disabled: status !== "attached" }}>
                <Button size="sm" variant="destructive" disabled={status !== "attached"} onClick={() => endTerminal.current?.()}>End terminal</Button>
              </PublicPart>
              <PublicPart path="settings.devices.terminals.viewer.detach" value={{ disabled: ending }}>
                <DialogClose render={<Button size="sm" variant="outline" disabled={ending} aria-keyshortcuts="Control+]" />}>
                  {status === "stopped" ? "Close" : "Detach"}
                </DialogClose>
              </PublicPart>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </PublicPart>
  );
}
