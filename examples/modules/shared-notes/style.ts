import type { CSSProperties } from "react"

export const page: CSSProperties = { maxWidth: 640, margin: "0 auto", padding: 24, display: "grid", gap: 20, fontSize: 14 }
export const pageTitle: CSSProperties = { fontSize: 20, fontWeight: 600, letterSpacing: "-0.02em", overflowWrap: "anywhere" }
export const sectionTitle: CSSProperties = { fontSize: 14, fontWeight: 600 }
export const row: CSSProperties = { borderTop: "1px solid var(--border)", paddingTop: 12, overflowWrap: "anywhere" }
export const quiet: CSSProperties = { color: "var(--muted-foreground)" }
export const notice: CSSProperties = { background: "var(--muted)", borderRadius: "var(--radius)", padding: 12 }
export const field: CSSProperties = {
  width: "100%", padding: "8px 10px", font: "inherit", color: "inherit", background: "var(--background)",
  border: "1px solid var(--border)", borderRadius: "var(--radius)",
}
