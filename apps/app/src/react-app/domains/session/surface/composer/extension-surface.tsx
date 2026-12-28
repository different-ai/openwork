import { useCallback, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AudioLines, LampDesk, X } from "lucide-react";
import type { ExtensionRuntime } from "@/react-app/kernel/desktop-permissions";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { VocalMixer, useVocalMix } from "./vocal-mixer";

function RoomSwitch({ runtime, name, label, disabled }: {
  runtime: ExtensionRuntime; name: string; label: string; disabled?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [uncertain, setUncertain] = useState(false);
  const state = useQuery({
    queryKey: ["den", "extension-switch", runtime.key, name],
    queryFn: ({ signal }) => runtime.toggle(name, undefined, signal),
    retry: false, gcTime: 0, refetchInterval: busy ? false : 10000,
  });
  const known = state.isSuccess && !uncertain;
  async function change(next: boolean) {
    if (disabled || busy || !known) return;
    setBusy(true);
    try {
      const confirmed = await runtime.toggle(name, next);
      const read = await state.refetch();
      setUncertain(read.data !== confirmed || confirmed !== next);
    } catch {
      setUncertain(true);
    } finally { setBusy(false); }
  }
  return <div className="flex min-h-12 items-center gap-3">
    <LampDesk className={known && state.data ? "size-5 text-amber-500" : "size-5 text-muted-foreground"} />
    <span className="min-w-0 flex-1 truncate">{label}</span>
    {!known && !state.isPending
      ? <Button size="sm" variant="ghost" onClick={async () => setUncertain(!(await state.refetch()).isSuccess)}>Check state</Button>
      : <span role="status" className="text-muted-foreground">{busy || state.isPending ? "Checking…" : state.data ? "On" : "Off"}</span>}
    <Switch aria-label={label} checked={known && state.data === true} disabled={!known || disabled || busy}
      onCheckedChange={next => void change(next)} />
  </div>;
}

export function ExtensionSurface({ runtime, draft, disabled, onChange, microphone, attachments }: {
  runtime: ExtensionRuntime;
  draft: string;
  disabled?: boolean;
  onChange: (draft: string) => void;
  microphone: boolean;
  attachments: boolean;
}) {
  const view = runtime.views.session;
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<Awaited<ReturnType<ExtensionRuntime["run"]>>>();
  const [error, setError] = useState(false);
  const mixer = useVocalMix();
  const clip = mixer.bytes;
  const active = useRef<AbortController | null>(null);
  const surface = useCallback((element: HTMLElement | null) => {
    if (!element) active.current?.abort();
  }, []);
  const tools = runtime.tools.filter(tool => tool.operation !== "audio" || view?.layout === "mixer");
  if (!view && !tools.length) return null;
  async function run(tool: typeof tools[number]) {
    if (active.current || !draft.trim() || disabled || (tool.operation === "audio" && (!attachments || !clip))) return;
    const request = active.current = new AbortController();
    setBusy(true);
    setError(false);
    setAnswer(undefined);
    try {
      const wav = tool.operation === "audio" ? clip : null;
      let binary = "";
      if (wav) for (let i = 0; i < wav.length; i += 8192) binary += String.fromCharCode(...wav.subarray(i, i + 8192));
      setAnswer(await runtime.run(tool.name, draft, wav ? btoa(binary) : undefined, request.signal));
    } catch { setError(true); }
    finally { active.current = null; setBusy(false); }
  }
  return <section ref={surface} aria-label={view?.title ?? "Model tools"} className="space-y-2 p-3 text-sm">
    {view && <h2 className="flex items-center gap-2 font-medium">
      {view.layout === "mixer" ? <AudioLines className="size-4" /> : <LampDesk className="size-4" />}{view.title}
    </h2>}
    {view?.layout === "mixer" && <VocalMixer enabled={microphone && !disabled} mixer={mixer} />}
    {view?.items.map((item, index) => "toggle" in item
      ? <RoomSwitch key={item.toggle} runtime={runtime} name={item.toggle} label={item.label} disabled={disabled} />
      : <Button key={index} type="button" variant="secondary" size="sm" className="me-1 max-w-full"
          title={item.command} disabled={disabled} onClick={() => onChange(draft ? `${draft}\n${item.command}` : item.command)}>
          <span className="truncate">{item.label}</span>
        </Button>)}
    {tools.length > 0 && <details>
      <summary className="cursor-pointer text-muted-foreground">Model tools · {tools.length}</summary>
      {tools.map(tool => <div key={tool.name} className="flex items-center justify-between gap-3 py-2">
        <span className="text-xs text-muted-foreground">{tool.operation === "audio" && !attachments ? "Audio uploads unavailable" :
          tool.backend ? "Share draft and reply with the extension. Uses your model allowance." :
          `Send ${tool.operation === "audio" ? "mix and draft" : "draft"} to your model. Uses your model allowance.`}</span>
        <Button size="sm" variant="outline" disabled={disabled || busy || !draft.trim() || (tool.operation === "audio" && (!clip || !attachments))}
          onClick={() => void run(tool)}>{tool.title}</Button>
      </div>)}
    </details>}
    <div aria-live="polite">
      {busy && <span>Waiting for model…</span>}
      {error && <span role="alert">Couldn’t confirm a result. Check your access before trying again.</span>}
      {answer && <div className="flex items-start justify-between gap-2">
        {answer.type === "text" ? <p className="max-h-36 overflow-auto whitespace-pre-wrap break-words">{answer.text}</p>
          : <a href={`data:image/png;base64,${answer.contentBase64}`} download="generated.png">
            <img className="max-h-48" src={`data:image/png;base64,${answer.contentBase64}`} alt="Download generated image" /></a>}
        <Button size="icon-sm" variant="ghost" aria-label="Dismiss result" onClick={() => setAnswer(undefined)}><X /></Button>
      </div>}
    </div>
  </section>;
}
