type Scene = "fold" | "work" | "chat" | "play" | "share" | "mark"

export type Parts = {
  "intro": { scene: Scene }
  "intro.caption": { scene: Scene }
  "intro.skip": { label: string; invoke: () => void }
}
