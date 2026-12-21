export function organizationReturn(
  visit: { start: string; index: number; depth: number },
  history: Pick<History, "length" | "state">,
) {
  if (visit.depth > 0 && visit.depth < history.length && visit.index + visit.depth === history.state?.idx) {
    return -visit.depth
  }
  return /^\/(?![\\/])/.test(visit.start) ? visit.start : "/session"
}
