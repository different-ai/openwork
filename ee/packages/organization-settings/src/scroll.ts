export function restorePosition(node: HTMLElement, top: number, hash: string) {
  const content = node.firstElementChild
  const stop = () => {
    observer?.disconnect()
    node.removeEventListener("wheel", stop)
    node.removeEventListener("touchstart", stop)
    node.removeEventListener("keydown", stop)
  }
  const apply = () => {
    if (hash) {
      const target = node.querySelector("#" + CSS.escape(hash))
      if (!target) return
      target.scrollIntoView()
    } else {
      node.scrollTop = top
      if (node.scrollTop < top - 1) return
    }
    stop()
  }
  const observer = content && (top || hash) ? new ResizeObserver(apply) : null
  if (observer && content) {
    observer.observe(content)
    node.addEventListener("wheel", stop)
    node.addEventListener("touchstart", stop)
    node.addEventListener("keydown", stop)
  }
  apply()
  return stop
}
