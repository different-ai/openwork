import type { NodeKind } from "./model.ts"
import { hex, mix, type Rgb } from "./paint.ts"

export interface Palette {
  readonly background: Rgb
  readonly raised: Rgb
  readonly text: Rgb
  readonly muted: Rgb
  readonly faint: Rgb
  readonly bright: Rgb
  readonly live: Rgb
  readonly stale: Rgb
  readonly glow: number
  readonly kinds: Record<NodeKind, Rgb>
}

const DARK: Record<NodeKind, Rgb> = {
  org: hex("#e8ecff"),
  team: hex("#bb9af7"),
  member: hex("#7aa2f7"),
  invite: hex("#737aa2"),
  agent: hex("#9ece6a"),
  connector: hex("#ff9e64"),
  model: hex("#f7768e"),
  computer: hex("#2ac3de"),
  limit: hex("#e0af68"),
  routine: hex("#73daca"),
  permission: hex("#c0a36e"),
}

const LIGHT: Record<NodeKind, Rgb> = {
  org: hex("#1f2335"),
  team: hex("#7847bd"),
  member: hex("#2e5bd6"),
  invite: hex("#8990b3"),
  agent: hex("#3f7d14"),
  connector: hex("#b15c00"),
  model: hex("#c0294a"),
  computer: hex("#0f7b93"),
  limit: hex("#8f5e15"),
  routine: hex("#16806b"),
  permission: hex("#6f5a1e"),
}

export function palette(mode: "dark" | "light", background?: Rgb): Palette {
  if (mode === "light") {
    const base = background ?? hex("#f6f7fb")
    const text = hex("#1f2335")
    return {
      background: base,
      raised: mix(base, text, 0.06),
      text,
      muted: mix(base, text, 0.58),
      faint: mix(base, text, 0.26),
      bright: hex("#000000"),
      live: hex("#3f7d14"),
      stale: hex("#b15c00"),
      glow: 0.3,
      kinds: LIGHT,
    }
  }
  const base = background ?? hex("#0d0e16")
  const text = hex("#c0caf5")
  return {
    background: base,
    raised: mix(base, text, 0.09),
    text,
    muted: mix(base, text, 0.55),
    faint: mix(base, text, 0.24),
    bright: hex("#ffffff"),
    live: hex("#9ece6a"),
    stale: hex("#e0af68"),
    glow: 0.42,
    kinds: DARK,
  }
}
