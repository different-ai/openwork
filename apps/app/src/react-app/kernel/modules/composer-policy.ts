type Input = {
  surface: "session" | "text" | "view";
  combined: boolean;
  ready: boolean;
  recording: boolean;
  recovering: boolean;
  toolbar?: boolean;
  attachments?: boolean;
  registry?: boolean;
  nativePrompt?: boolean;
  nativeTone?: boolean;
};

export type ComposerPolicy = {
  surface: Input["surface"];
  voice: boolean;
  send: boolean;
  attachments: boolean;
  placements: boolean;
  voicePlacements: boolean;
  nativeVoice: boolean;
  registry: boolean;
  nativePrompt: boolean;
  nativeTone: boolean;
};

const mounted = new WeakMap<HTMLElement, ComposerPolicy>();

export function composerControls(input: Input) {
  const ready = input.ready && !input.recording;
  const placements = input.surface !== "view" && Boolean(input.toolbar);
  const nativeVoice = input.recording || input.recovering;
  const policy: ComposerPolicy = {
    surface: input.surface,
    voice: !input.combined || !ready,
    send: !input.combined || ready,
    attachments: !!input.attachments,
    placements,
    voicePlacements: placements && !nativeVoice,
    nativeVoice,
    registry: input.registry !== false,
    nativePrompt: !!input.nativePrompt,
    nativeTone: !!input.nativeTone,
  };
  return {
    ...policy,
    attach(element: HTMLDivElement | null) {
      if (element) mounted.set(element, policy);
    },
  };
}

export function composerPolicies() {
  if (typeof document === "undefined") return [];
  const active: ComposerPolicy[] = [];
  for (const element of document.querySelectorAll<HTMLElement>("[data-public-composer]")) {
    const pane = element.closest("[data-workbench-pane]");
    if (pane && pane.getAttribute("data-workbench-pane-focused") !== "true") continue;
    if (element.closest("[hidden]")) continue;
    const policy = mounted.get(element);
    if (policy) active.push(policy);
  }
  return active;
}
