export function captureChatFocus() {
  const editor = "[data-composer-editor]"
  const scope = ["[data-cloud-thread-composer]", "[data-cloud-start-composer]", '[data-workbench-pane-focused="true"]', ""]
    .find(root => document.querySelector(root + " " + editor))
  if (scope === undefined) return
  const href = window.location.href
  const target = scope + " " + editor + '[contenteditable="true"]'
  return () => {
    const settings = window.location.href
    const observer = new MutationObserver(restore)
    const timeout = setTimeout(stop, 15_000)
    function stop() {
      observer.disconnect()
      clearTimeout(timeout)
      document.removeEventListener("focusin", stop)
    }
    function restore() {
      if (window.location.href === settings) return
      if (window.location.href !== href || document.activeElement !== document.body) return stop()
      const composer = document.querySelector<HTMLElement>(target)
      if (!composer) return
      stop()
      composer.focus({ preventScroll: true })
      document.getSelection()?.collapse(composer, composer.childNodes.length)
    }
    observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["contenteditable"] })
    document.addEventListener("focusin", stop)
  }
}
