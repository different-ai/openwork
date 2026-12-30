export const SCENES = ["fold", "work", "chat", "play", "share", "mark"] as const;
export type Scene = (typeof SCENES)[number];
export type ScreenRect = { x: number; y: number; width: number; height: number };
export type Viewport = { width: number; height: number; ratio: number };

export type IntroCommand =
  | { type: "start"; canvas: OffscreenCanvas; viewport: Viewport; dark: boolean; surface: string }
  | { type: "resize"; viewport: Viewport }
  | { type: "scene"; scene: Scene }
  | { type: "pointer"; x: number; y: number }
  | { type: "press"; x: number; y: number }
  | { type: "land"; from: ScreenRect | null; seconds: number };

export type IntroReport = "drawn" | "unsupported";
