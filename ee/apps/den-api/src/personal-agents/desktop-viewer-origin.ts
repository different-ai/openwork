export function desktopViewerOrigin(input: { header: string | null; declared: string | undefined; fallback: string }) {
  const raw = input.header?.trim()
  if (raw) {
    try {
      const parsed = new URL(raw)
      if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.origin
    } catch {
    }
  }
  return input.declared ?? new URL(input.fallback).origin
}
