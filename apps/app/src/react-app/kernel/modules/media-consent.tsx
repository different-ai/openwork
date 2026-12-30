import { createRoot } from "react-dom/client";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import type { MediaSourceKind } from "@openwork/types/extensions";

const sources = {
  microphone: "your microphone", camera: "your camera", screen: "the screen or window you select",
  tabAudio: "audio from one browser tab", appAudio: "all audio from one Mac app",
};

type Prompt = { name: string; source: MediaSourceKind; purpose: string; problem?: string; settings?: () => void };

function MediaConsent({ prompt, answer }: { prompt: Prompt; answer: (yes: boolean) => void }) {
  return (
    <Dialog open onOpenChange={open => { if (!open) answer(false); }}>
      <DialogContent showCloseButton={false}>
        <div className="grid gap-2 break-words">
          <DialogTitle>Allow <bdi>{prompt.name}</bdi> to use {sources[prompt.source]}?</DialogTitle>
          <DialogDescription>{prompt.purpose}</DialogDescription>
          {prompt.problem && <p role="alert" className="text-sm text-destructive">{prompt.problem}</p>}
        </div>
        <DialogFooter>
          {prompt.settings && <Button type="button" variant="ghost" onClick={prompt.settings}>Open Settings</Button>}
          <Button type="button" variant="outline" onClick={() => answer(false)}>Cancel</Button>
          <Button type="button" onClick={event => { if (event.isTrusted) answer(true); }}>
            {prompt.problem ? "Try again" : prompt.source === "appAudio" ? "Choose app" : prompt.source === "tabAudio" ? "Choose tab" : prompt.source === "screen" ? "Choose source" : "Allow once"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function confirmMedia(prompt: Prompt, signal: AbortSignal) {
  return new Promise<boolean>(resolve => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    let finished = false;
    const abort = () => answer(false);
    function answer(yes: boolean) {
      if (finished) return;
      finished = true;
      signal.removeEventListener("abort", abort);
      queueMicrotask(() => { root.unmount(); container.remove(); });
      resolve(yes);
    }
    signal.addEventListener("abort", abort, { once: true });
    root.render(<MediaConsent prompt={prompt} answer={answer} />);
  });
}
