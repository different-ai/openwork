let draining = false
const listeners = new Set<() => void>()

function invoke(listener: () => void): void {
  try {
    listener()
  } catch {
  }
}

export function markDraining(): void {
  if (draining) return
  draining = true
  const pending = [...listeners]
  listeners.clear()
  for (const listener of pending) invoke(listener)
}

export function onDraining(listener: () => void): () => void {
  if (draining) {
    invoke(listener)
    return () => {}
  }
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function isDraining(): boolean {
  return draining
}
