import { useState } from "react"
import { mountDaybook } from "./daybook-view.mjs"
import html from "./daybook.html"
import base from "./base.css"
import sound from "./sound.css"
import worklet from "../sound/tap.mjs?worklet"

type DaybookProps = {
  connect(signal: AbortSignal): Parameters<typeof mountDaybook>[1]
  options?: Parameters<typeof mountDaybook>[2]
  back: { label: string; onClick(): void }
}

export function Daybook({ connect, options, back }: DaybookProps) {
  const [attach] = useState(() => (element: HTMLDivElement) => {
    const root = element.shadowRoot ?? element.attachShadow({ mode: "open" })
    const style = document.createElement("style")
    style.textContent = base.replace(":root", ":host") + sound +
      ":host{display:block;min-height:100%;color-scheme:light;container-type:inline-size}@container(max-width:700px){.split{grid-template-columns:1fr}.wrap{padding:24px 16px}}"
    const body = new DOMParser().parseFromString(html, "text/html").body
    const home = body.querySelector("a")
    if (home) {
      home.textContent = back.label
      home.onclick = event => { event.preventDefault(); back.onClick() }
    }
    root.replaceChildren(style, ...body.children)
    const tap = URL.createObjectURL(new Blob([worklet], { type: "text/javascript" }))
    const lifetime = new AbortController()
    const stop = mountDaybook(root, connect(lifetime.signal), { ...options, tap })
    return () => {
      lifetime.abort()
      stop()
      URL.revokeObjectURL(tap)
    }
  })
  return <div ref={attach} style={{ height: "100%", overflow: "auto" }} />
}
