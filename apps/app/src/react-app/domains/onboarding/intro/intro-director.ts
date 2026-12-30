import { LOCAL_PREFERENCES_KEY } from "@/react-app/kernel/local-preferences-storage";
import { isDesktopRuntime } from "@/app/lib/runtime-env";
import type { IntroCommand, IntroReport, Scene, Viewport } from "./messages";

const SEEN_KEY = "openwork.intro.seen";
const START_WITHIN_MS = 4_000;
const REVEAL_SECONDS = 2.8;
const SKIP_SECONDS = 0.95;
const COMPOSER = '[data-composer-editor][contenteditable="true"]';

const CHAPTERS: readonly { scene: Scene; ms: number }[] = [
  { scene: "fold", ms: 1_600 },
  { scene: "work", ms: 3_300 },
  { scene: "chat", ms: 3_300 },
  { scene: "play", ms: 3_300 },
  { scene: "share", ms: 3_300 },
  { scene: "mark", ms: 2_300 },
];

export type IntroView = {
  stage: "waiting" | "playing" | "landing" | "done";
  scene: Scene;
  drawn: boolean;
  played: boolean;
};

function isFirstLaunch(): boolean {
  if (!isDesktopRuntime()) return false;
  try {
    return localStorage.getItem(LOCAL_PREFERENCES_KEY) === null && localStorage.getItem(SEEN_KEY) === null;
  } catch {
    return false;
  }
}

function rememberSeen() {
  try {
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    return;
  }
}

class IntroDirector {
  private current: IntroView = { stage: isFirstLaunch() ? "waiting" : "done", scene: "fold", drawn: false, played: false };
  private readonly listeners = new Set<() => void>();
  private worker: Worker | null = null;
  private host: HTMLElement | null = null;
  private timer: number | undefined;
  private waiting: AbortController | null = null;

  readonly view = () => this.current;

  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    if (this.current.stage === "waiting" && !this.waiting) this.giveUpWhenAppIsInUse();
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly attach = (host: HTMLElement | null) => {
    if (!host) return;
    this.waiting?.abort();
    window.clearTimeout(this.timer);
    rememberSeen();
    host.focus({ preventScroll: true });
    this.host = host;
    this.change({ stage: "playing", scene: "fold", drawn: false, played: false });
    const release = this.open(host);
    return () => {
      release();
      this.host = null;
      window.setTimeout(() => {
        if (!this.host) this.finish();
      });
    };
  };

  readonly skip = () => this.land(SKIP_SECONDS);

  private land(seconds: number) {
    if (this.current.stage !== "playing") return;
    window.clearTimeout(this.timer);
    this.send({ type: "land", from: readComposer(), seconds });
    this.change({ stage: "landing" });
    focusComposer();
    this.timer = window.setTimeout(() => {
      const unclaimed = document.activeElement === document.body || this.host?.parentElement?.contains(document.activeElement);
      this.finish();
      if (unclaimed) focusComposer();
    }, seconds * 1_000 + 50);
  }

  readonly landWhenAttached = (node: HTMLElement | null) => {
    if (node) this.land(REVEAL_SECONDS);
  };

  readonly replay = () => this.change({ stage: "playing", scene: "fold", drawn: false, played: false });

  private readonly finish = () => {
    this.waiting?.abort();
    window.clearTimeout(this.timer);
    this.change({ stage: "done" });
  };

  private change(next: Partial<IntroView>) {
    this.current = { ...this.current, ...next };
    for (const listener of this.listeners) listener();
  }

  private send(command: IntroCommand, transfer: Transferable[] = []) {
    this.worker?.postMessage(command, transfer);
  }

  private giveUpWhenAppIsInUse() {
    this.waiting = new AbortController();
    const options = { capture: true, signal: this.waiting.signal };
    window.addEventListener("pointerdown", this.finish, options);
    window.addEventListener("keydown", this.finish, options);
    this.timer = window.setTimeout(this.finish, START_WITHIN_MS);
  }

  private open(host: HTMLElement) {
    const canvas = document.createElement("canvas");
    canvas.className = "size-full";
    host.append(canvas);
    const worker = new Worker(new URL("./intro.worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    worker.onerror = this.finish;
    worker.onmessage = ({ data }: MessageEvent<IntroReport>) => {
      if (data === "unsupported") return this.finish();
      this.change({ drawn: true });
      this.play(0);
    };
    const surface = canvas.transferControlToOffscreen();
    this.send({
      type: "start", canvas: surface, viewport: readViewport(),
      dark: document.documentElement.dataset.theme === "dark",
      surface: getComputedStyle(host).getPropertyValue("--slate-1").trim(),
    }, [surface]);

    const listening = new AbortController();
    const { signal } = listening;
    window.addEventListener("resize", () => this.send({ type: "resize", viewport: readViewport() }), { signal });
    window.addEventListener("pointermove", ({ clientX: x, clientY: y }) => this.send({ type: "pointer", x, y }), { signal, passive: true });
    window.addEventListener("pointerdown", ({ clientX: x, clientY: y }) => this.send({ type: "press", x, y }), { signal, passive: true });
    window.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      this.skip();
    }, { signal, capture: true });
    return () => {
      listening.abort();
      window.clearTimeout(this.timer);
      worker.terminate();
      canvas.remove();
      this.worker = null;
    };
  }

  private play(index: number) {
    if (this.current.stage !== "playing") return;
    const chapter = CHAPTERS[index];
    if (!chapter) return this.change({ played: true });
    if (index > 0) this.send({ type: "scene", scene: chapter.scene });
    this.change({ scene: chapter.scene });
    this.timer = window.setTimeout(() => this.play(index + 1), chapter.ms);
  }
}

export const introDirector = new IntroDirector();

function readViewport(): Viewport {
  return { width: window.innerWidth, height: window.innerHeight, ratio: Math.min(window.devicePixelRatio, 2) };
}

function focusComposer() {
  document.querySelector<HTMLElement>(COMPOSER)?.focus({ preventScroll: true });
}

function readComposer() {
  const editor = document.querySelector("[data-composer-editor]");
  const box = (editor?.closest("[data-composer-frame]") ?? editor)?.getBoundingClientRect();
  return box ? { x: box.x, y: box.y, width: box.width, height: box.height } : null;
}
