import { attachPlayer } from "/player.mjs"
import { transcript } from "/transcript.mjs"
import { element, fail, signIn } from "/access.mjs"

const segments = [
  "This is where we left the draft.",
  "The team chose a cooler color palette.",
  "Keep this transition in the next cut.",
  "The final shot is ready for review.",
].map((text, index) => ({ text, start: index * 2, end: index * 2 + 2 }))

async function open() {
  const client = signIn()
  const { identity } = await client.discover()
  const players = await Promise.all([...document.querySelectorAll("video")].map(async media => {
    const target = await attachPlayer(client, media, { asset: "demo-v1", controllers: [identity.actor], onError: fail })
    media.dataset.instance = target.key
    return target
  }))
  const select = document.querySelector("select")
  const container = document.querySelector("#segments")
  let binding
  const cues = segments.map(({ start, text }, index) => {
    const button = element("button", undefined, "cue")
    button.append(element("time", "00:0" + start), element("span", text))
    button.onclick = () => binding.select(index).catch(fail)
    container.append(button)
    return button
  })
  const follow = () => {
    binding?.stop()
    const { key, asset } = players[select.selectedIndex]
    binding = transcript(client, { key, asset }, segments, index => {
      cues.forEach((cue, position) => cue.setAttribute("aria-current", String(position === index)))
    }, fail)
  }
  select.disabled = false
  select.onchange = follow
  follow()
  document.querySelector("#status").textContent = "Connected"
}
open().catch(fail)
