const maxAssets = 16

function sibling(file: string, reference: string) {
  const value = reference.trim().split(/[?#]/)[0] ?? ""
  if (!value || value.startsWith("//") || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return null
  if (value.startsWith("/")) return value
  const folder = file.includes("/") ? file.slice(0, file.lastIndexOf("/") + 1) : ""
  return `${folder}${value}`
}

export async function runnablePage(html: string, file: string, read: (path: string) => Promise<string>) {
  const page = new DOMParser().parseFromString(html, "text/html")
  const assets = [
    ...[...page.querySelectorAll<HTMLLinkElement>("link[href]")].filter(link => link.relList.contains("stylesheet"))
      .map(element => ({ element, path: sibling(file, element.getAttribute("href") ?? "") })),
    ...[...page.querySelectorAll<HTMLScriptElement>("script[src]")].map(element => ({ element, path: sibling(file, element.getAttribute("src") ?? "") })),
  ].flatMap(({ element, path }) => path ? [{ element, path }] : []).slice(0, maxAssets)
  if (!assets.length) return html
  const loaded = await Promise.all(assets.map(async ({ element, path }) => ({ element, text: await read(path).catch(() => null) })))
  let changed = false
  for (const { element, text } of loaded) {
    if (text === null) continue
    changed = true
    if (element instanceof HTMLLinkElement) {
      const style = page.createElement("style")
      const media = element.getAttribute("media")
      if (media) style.setAttribute("media", media)
      style.textContent = text
      element.replaceWith(style)
    } else {
      element.removeAttribute("src")
      element.textContent = text.replace(/<\/script/gi, "<\\/script")
    }
  }
  return changed ? `<!doctype html>\n${page.documentElement.outerHTML}` : html
}
