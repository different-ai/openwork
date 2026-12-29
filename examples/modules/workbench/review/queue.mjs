import { signIn, fail, element } from "/access.mjs"
import { cue } from "/cues.mjs"

const client = signIn()
const list = document.querySelector(".review-list")
async function render() {
  const rows = await client.call("intake.queue@1")
  list.replaceChildren()
  if (!rows.length) list.append(element("p", "No recordings are waiting for review.", "panel"))
  for (const { key, value } of rows) {
    const card = element("article", undefined, "panel")
    const head = element("div", undefined, "row")
    const ready = value.state === "ready"
    head.append(element("h2", value.title), element("span", ready ? "Ready" : "Needs review", "pill"))
    const info = element("p", "Clip from " + value.start + " to " + value.end + " seconds")
    const actions = element("div", undefined, "controls")
    if (value.asset === "demo-v1") {
      const media = element("video")
      media.controls = true
      media.muted = true
      media.playsInline = true
      media.src = "/recording.mp4#t=" + value.start + "," + value.end
      card.append(head, media, info)
    } else card.append(head, info)
    if (ready) {
      const input = element("input")
      input.placeholder = "Player ID"
      input.setAttribute("aria-label", "Player ID")
      const send = element("button", "Play on screen", "primary")
      const event = crypto.randomUUID()
      send.onclick = async () => {
        try {
          await cue(client, { key: input.value, asset: value.asset }, { event, start: value.start, end: value.end })
          send.disabled = true
          send.textContent = "Cue sent"
        } catch (error) { fail(error) }
      }
      actions.append(input, send)
    } else {
      const accept = element("button", "Use in presentation", "primary")
      accept.onclick = async () => {
        try { await client.call("intake.accept@1", { key }); await render() }
        catch (error) { fail(error) }
      }
      actions.append(accept)
    }
    card.append(actions)
    list.append(card)
  }
}
render().catch(fail)
