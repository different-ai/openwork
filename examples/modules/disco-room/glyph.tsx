import type { CSSProperties } from "react"
const paths = {
  back: "M20 12H4m7-7-7 7 7 7",
  close: "m6 6 12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  arrow: "M12 20V4m-7 7 7-7 7 7",
  down: "m6 9 6 6 6-6",
  right: "m9 5 7 7-7 7",
  left: "m15 5-7 7 7 7",
  song: "M3 4h7v4H3ZM14 4h7v4h-7ZM3 11h18v3H3ZM3 17h11v3H3ZM18 17h3v3h-3Z",
  trash: "M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  undo: "M9 5 3 11l6 6M3 11h11a6 6 0 0 1 6 6v1",
  redo: "m15 5 6 6-6 6m6-6H10a6 6 0 0 0-6 6v1",
  reset: "M4 9a8.6 8.6 0 1 1-.3 5M4 3v6h6",
  rewind: "M5.5 5v14M18 5 8.5 12 18 19Z",
  mic: "M8.6 5.5a3.4 3.4 0 1 1 6.8 0v6a3.4 3.4 0 0 1-6.8 0zM5 10.5v1a7 7 0 0 0 14 0v-1M12 18.5V22",
  hum: "M2 12v.1M5.5 9v6M9 4v16m3.5-12v8M16 5v14m3.5-10v6M22 12v.1",
  sing: "M11 9.5a5.5 5.5 0 1 1 3.5 3.5L6.2 21.2a1.9 1.9 0 0 1-2.7-2.7zM11.7 4.7l7.6 7.6M5 17l2.5 2.5",
  downfile: "M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  upload: "M12 16V3m5 5-5-5-5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4",
  expand: "M3 9V4a1 1 0 0 1 1-1h5m6 0h5a1 1 0 0 1 1 1v5m0 6v5a1 1 0 0 1-1 1h-5m-6 0H4a1 1 0 0 1-1-1v-5",
  shrink: "M9 3v6H3m12-6v6h6m-6 12v-6h6m-12 6v-6H3",
  sound: "M3 9h4l5-4v14l-5-4H3ZM16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14",
  mute: "M3 9h4l5-4v14l-5-4H3Zm13 1 5 5m0-5-5 5",
  help: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9 9a3 3 0 1 1 4.4 2.64c-1 .53-1.4.88-1.4 2.36M12 17h.01",
  mix: "M5 3v9m0 4v5M3 12h4v4H3ZM12 3v3m0 4v11M10 6h4v4h-4ZM19 3v11m0 4v3m-2-7h4v4h-4Z",
  settings:
    "M3 6h10m4 0h4M3 12h3m4 0h11M3 18h10m4 0h4M13 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM6 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0ZM13 18a2 2 0 1 0 4 0 2 2 0 0 0-4 0Z",
  grid: "M3 4h7v6H3ZM14 4h7v6h-7ZM3 14h7v6H3Zm11 0h7v6h-7Z",
  seq: "M3 5h5m5 0h5M8 10h8m3 0h2M3 15h2m7 0h5M6 20h4m6 0h5",
  code: "m7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18",
  sparkle: "M11 3q1 8 8 9-7 1-8 9-1-8-8-9 7-1 8-9ZM19 2v5m-2.5-2.5h5M4 17v4m-2-2h4",
  film: "M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 9h18M8 4l-2 5M14 4l-2 5M20 4l-2 5",
  file: "M5 5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2ZM14 3v6h5M9 13h6m-6 4h4",
  notes:
    "M9 16V6l11-2v10M9 9l11-2M9 17a3.5 2.5 0 1 1-7 0 3.5 2.5 0 1 1 7 0ZM20 15a3.5 2.5 0 1 1-7 0 3.5 2.5 0 1 1 7 0Z",
  check: "M4 12l5 5L20 6",
  palette:
    "M11 21a9 9 0 1 1 10-9c0 2-1 3-3 3h-2c-1.2 0-1.9.8-1.5 2 .8 2.2.3 4-3.5 4ZM7.5 10h.1m2.8-3h.1m4.5.3h.1m2.4 3.4h.1",
  shuffle:
    "M3 6h2c6 0 8 12 14 12h2m-4-4 4 4-4 4M3 18h2c1.8 0 3.1-1.1 4.8-3.2M14 9c1.7-2 2.9-3 5-3h2m-4-4 4 4-4 4",
  kick: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0Z",
  clap: "M3 10c0 4 18 4 18 0s-18-4-18 0ZM3 10v7c0 4 18 4 18 0v-7M7 13v6m10-6v6M5 2l9 8M20 2l-9 6",
  hats: "M3 10Q12 3 21 10ZM3 14Q12 10 21 14ZM12 4v2m0 8v7m-4 0h8",
  tamb: "M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM10 2h4m-4 20h4M2 10v4m20-4v4M6 7l2 2m8 6 2 2m0-10-2 2M6 17l2-2",
  bass: "M2 12c5 0 5-6 10-6s5 6 10 6M2 12c5 0 5 6 10 6s5-6 10-6M2 12h20",
  keys: "M3 5h18v14H3ZM9 5v14m6-14v14M7 5v7h2m4-7v7h2",
  arp: "M3 17h4v3H3ZM8 12h4v3H8Zm5-5h4v3h-4Zm5-5h3v3h-3Z",
  lead: "M2 13q3-14 7 0t7 0q3-14 6-1",
  voice: "M8 5.5a4 4 0 1 1 8 0v6a4 4 0 0 1-8 0zM5 11a7 7 0 0 0 14 0m-7 7v4",
  play: "M7 4.7a1 1 0 0 1 1.5-.85l12 7.3a1 1 0 0 1 0 1.7l-12 7.3a1 1 0 0 1-1.5-.85Z",
  pause: "M6 4h4v16H6ZM14 4h4v16h-4Z",
  stop: "M5 5h14v14H5Z",
}
export type GlyphName = keyof typeof paths
export function Icon({ name, size = 17, style }: { name: GlyphName; size?: number; style?: CSSProperties }) {
  const fill = ["play", "stop", "pause"].includes(name)
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill={fill ? "currentColor" : "none"} stroke="currentColor" strokeWidth={name === "seq" ? 2.9 : fill ? 1 : 1.7} strokeLinecap="round" strokeLinejoin="round" style={style}><path d={paths[name]} /></svg>
  )
}
export function Orbit({ size = 28, className }: { size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} viewBox="0 0 36 36" fill="none" strokeWidth="2.4" className={className}>
      {[0, 1, 2].map(i => <ellipse key={i} cx={13 + 5 * i} cy={20 - 2 * i} rx="8" ry="13.5" stroke={["#ffad70", "#f297c7", "#bbb2ff"][i]} transform={`rotate(32 ${13 + 5 * i} ${20 - 2 * i})`} />)}
    </svg>
  )
}
