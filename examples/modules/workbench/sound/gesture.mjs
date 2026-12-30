// Accept a pair of brief impulses with silence on both sides. All times use the device sample clock.
export class DoubleClap {
  constructor() { this.reset() }
  reset() {
    this.start = null
    this.first = null
    this.quiet = null
    this.until = -Infinity
    this.armed = false
  }
  observe(time, rms, peak) {
    if (time < this.until) return false
    if (rms < 0.028) {
      if (this.quiet === null) this.quiet = time
      if (this.start !== null && time - this.quiet >= 0.04) {
        const start = this.start
        this.start = null
        const width = this.quiet - start
        if (width <= 0 || width > 0.095) { this.first = null; return false }
        const gap = this.first === null ? null : start - this.first
        if (gap !== null && gap >= 0.15 && gap <= 0.58) {
          this.reset()
          this.until = time + 2.2
          return true
        }
        this.first = start
      }
      if (time - this.quiet >= 0.055) this.armed = true
    } else {
      if (this.armed && peak > 0.42 && rms > 0.075) this.start = time
      this.armed = false
      this.quiet = null
    }
    return false
  }
}

export function footControl(target, activate, delay = 120) {
  let epoch = 0, timer, armed = false
  function cancel() { epoch++; clearTimeout(timer) }
  function stop() { armed = false; cancel() }
  const owner = target.ownerDocument
  const root = target.getRootNode?.() ?? owner
  function key(event) {
    if (event.key === "Escape") { stop(); return }
    if (!armed || event.key !== "F8" || event.repeat || event.isComposing || root.activeElement !== target) return
    event.preventDefault()
    cancel()
    const token = epoch
    timer = setTimeout(() => {
      if (armed && epoch === token && target.isConnected && root.activeElement === target && !target.disabled && !owner.hidden) activate()
    }, delay)
  }
  const lifetime = new AbortController()
  const options = { capture: true, signal: lifetime.signal }
  owner.addEventListener("keydown", key, options)
  target.addEventListener("blur", cancel, options)
  owner.addEventListener("visibilitychange", cancel, options)
  owner.defaultView.addEventListener("blur", cancel, options)
  return { get armed() { return armed }, arm() { cancel(); armed = true; target.focus() }, stop, close() { stop(); lifetime.abort() } }
}
