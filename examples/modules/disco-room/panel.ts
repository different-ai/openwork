// The desktop panel can put the page in a block with auto height. A size
// container contributes no height of its own, so 100% alone can resolve to
// zero. Give the studio a definite height so its mixer and projection can
// also resolve their percentages and container queries. Leave the host alone.
export function fitPanel(room: HTMLElement | null) {
  const page = room?.parentElement
  const panel = page?.parentElement
  if (!room || !panel || !page?.hasAttribute("data-source-page")) return

  const measure = () => {
    const height = panel.getBoundingClientRect().bottom - page.getBoundingClientRect().top
    if (height > 0) room.style.height = `${height}px`
  }
  const sizes = new ResizeObserver(measure)
  // A pending release adds an update row above the page. It can appear
  // during playback and wrap onto more lines when the window narrows.
  const watch = () => {
    sizes.disconnect()
    sizes.observe(panel)
    const banner = page.previousElementSibling
    if (banner?.hasAttribute("data-extension-update")) sizes.observe(banner)
    measure()
  }
  const rows = new MutationObserver(watch)
  rows.observe(panel, { childList: true })
  watch()
  return () => {
    rows.disconnect()
    sizes.disconnect()
    room.style.removeProperty("height")
  }
}
