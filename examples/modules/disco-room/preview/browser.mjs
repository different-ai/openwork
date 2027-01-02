import * as React from "react"
import * as jsx from "react/jsx-runtime"
import { createRoot } from "react-dom/client"
import activate from "./release.mjs"

// No microphone, Cloud session, backend, or credentials in the preview.
const media = {
  available: () => false,
  request: async () => ({ ok: false, reason: "unsupported", message: "The preview has no microphone." }),
}
const { exports: studio } = await activate({ react: React, "react/jsx-runtime": jsx, "openwork:media": media })
const root = createRoot(document.querySelector("main"))
const page = studio.content[studio.sidebar.top.href]
function open() {
  const room = React.createElement(page.render, { workspaceId: "preview", close, reportRecording() {} })
  root.render(React.createElement("div", { "data-source-page": studio.sidebar.top.href }, room))
}
function close() {
  root.render(React.createElement("button", { onClick: open }, `Reopen ${page.label}`))
}
open()
