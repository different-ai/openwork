import { useCallback, useMemo, useRef, useState } from "react";
import { Mic, Square, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { encodeClip, recordClip } from "@/react-app/kernel/clip-recorder";

type Track = { name: string; gain: number; samples?: Float32Array };
const initial: Track[] = [{ name: "Lead", gain: 85 }, { name: "Harmony", gain: 55 }];

function mix(tracks: Track[]) {
  const length = Math.max(...tracks.map(track => track.samples?.length ?? 0));
  if (!length) return;
  const result = new Float32Array(length);
  for (const { samples, gain } of tracks) {
    if (!samples) continue;
    for (let i = 0; i < samples.length; i++) result[i] += samples[i] * gain / 100;
  }
  return encodeClip(result);
}

export function useVocalMix() {
  const [tracks, setTracks] = useState(initial);
  const bytes = useMemo(() => mix(tracks), [tracks]);
  return { tracks, setTracks, bytes };
}

export function VocalMixer({ enabled, mixer }: { enabled: boolean; mixer: ReturnType<typeof useVocalMix> }) {
  const { tracks, setTracks, bytes } = mixer;
  const [undo, setUndo] = useState<Track[]>();
  const [recording, setRecording] = useState<number>();
  const [peak, setPeak] = useState(0);
  const [warning, setWarning] = useState("");
  const download = useRef<HTMLAnchorElement>(null);
  const capture = useRef<AbortController | null>(null);
  const finish = useRef<Awaited<ReturnType<typeof recordClip>> | null>(null);
  const preview = useCallback((audio: HTMLAudioElement | null) => {
    if (!bytes || !audio || !download.current) return;
    const objectUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
    audio.src = objectUrl;
    download.current.href = objectUrl;
    return () => URL.revokeObjectURL(objectUrl);
  }, [bytes]);
  const recordingSurface = useCallback((element: HTMLDivElement | null) => {
    if (element && enabled) return;
    capture.current?.abort();
    capture.current = null;
    finish.current = null;
    if (element) setRecording(undefined);
  }, [enabled]);
  async function record(index: number) {
    if (!enabled || capture.current) return;
    const controller = capture.current = new AbortController();
    setWarning("");
    setPeak(0);
    setRecording(index);
    function fail() {
      if (controller.signal.aborted) return;
      setWarning("Couldn’t save this take. Check microphone access and stop within 30 seconds.");
      setRecording(undefined);
      capture.current = null;
      finish.current = null;
    }
    try {
      const stop = await recordClip(controller.signal, fail, setPeak);
      if (!controller.signal.aborted) finish.current = stop;
    } catch { fail(); }
  }
  async function stop(index: number) {
    const controller = capture.current;
    const save = finish.current;
    finish.current = null;
    if (!save) controller?.abort();
    try {
      if (!save) return;
      const clip = await save();
      if (controller?.signal.aborted) return;
      const view = new DataView(clip.buffer, 44);
      const samples = Float32Array.from({ length: view.byteLength / 2 }, (_, i) => view.getInt16(i * 2, true) / 32768);
      setUndo(tracks);
      setTracks(tracks.map((t, i) => i === index ? { ...t, samples } : t));
    } catch { if (!controller?.signal.aborted) setWarning("Couldn’t save this take. Record again."); }
    finally { if (controller === capture.current) { setRecording(undefined); capture.current = null; } }
  }
  return <div ref={recordingSurface} className="space-y-2">
    {tracks.map(({ name, samples, gain }, index) => <div key={name} className="flex items-center gap-3">
      <Button size="icon-sm" variant={recording === index ? "destructive" : "outline"}
        disabled={!enabled || (recording !== undefined && recording !== index)}
        aria-label={recording === index ? "Stop recording" : `Record ${name}`}
        onClick={() => void (recording === index ? stop(index) : record(index))}>
        {recording === index ? <Square /> : <Mic />}
      </Button>
      <span className="w-16 font-medium">{name}</span>
      {recording === index ? <meter className="min-w-0 flex-1" aria-label="Input level" value={peak} max={1} />
        : <input className="min-w-0 flex-1 accent-primary" type="range" aria-label={`${name} level`} min={0} max={100}
            value={gain} disabled={recording !== undefined} onChange={e => setTracks(tracks.map((t, i) => i === index ? { ...t, gain: Number(e.target.value) } : t))} />}
      <span className="w-10 text-right text-xs tabular-nums">{gain}%</span>
      <span className="w-12 text-right text-xs tabular-nums text-muted-foreground">{recording === index ? "Live" : samples ? `${(samples.length / 16000).toFixed(1)} s` : "Empty"}</span>
    </div>)}
    <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
      {!bytes ? <span>{enabled ? "On this device · 30 seconds per take" : "Recording unavailable"}</span>
        : <><a ref={download} className="order-1 underline" download="mix.wav">Save WAV</a>
          <audio ref={preview} aria-label="Mix preview" className="h-9 min-w-0 flex-1" controls /></>}
      {undo && <Button size="sm" variant="ghost" disabled={recording !== undefined} onClick={() => { setTracks(undo); setUndo(undefined); }}><Undo2 />Undo take</Button>}
    </div>
    {warning && <p role="alert">{warning}</p>}
  </div>;
}
