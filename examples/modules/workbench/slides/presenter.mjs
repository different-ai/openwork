import { deck } from "/cues.mjs"
import { element, fail, signIn } from "/access.mjs"

const slides = [
  { title: "Opening frame", start: 0, end: 2 },
  { title: "Palette and transition", start: 2, end: 5.5 },
  { title: "Final cut", start: 5.5, end: 7.8 },
]
async function mount() {
  const params = new URLSearchParams(location.hash.slice(1))
  const client = signIn()
  const { identity } = await client.discover()
  const field = document.querySelector("#status")
  let index = -1
  let target, sender, stop
  const pair = document.querySelector("#pair")
  const replay = document.querySelector("#replay")
  const pause = document.querySelector("#pause")
  const attach = key => {
    stop?.()
    target = { key, asset: "demo-v1" }
    sender = deck(client, target)
    stop = client.follow("player.observe@1", { key }, state => {
      field.textContent = (state.playing ? "Playing · " : "Ready · ") + state.time.toFixed(1) + " s"
      buttons.forEach(button => button.disabled = false)
      pause.disabled = false
    }, fail, { interval: 250 })
  }
  const buttons = slides.map((slide, i) => {
    const button = element("button", undefined, "slide")
    button.disabled = true
    button.append(element("strong", String(i + 1).padStart(2, "0")), element("span", slide.title))
    button.onclick = () => {
      index = i
      buttons.forEach((other, k) => other.setAttribute("aria-current", String(i === k)))
      replay.disabled = false
      sender.show(i, slide).catch(fail)
    }
    document.querySelector("#deck").append(button)
    return button
  })
  pair.onclick = async () => {
    pair.disabled = true
    document.querySelector("[role=alert]").hidden = true
    const invitation = await client.call("screens.invite@1").catch(() => null)
    if (!invitation) {
      pair.disabled = false
      return fail(new Error("A screen needs its own sign-in. Ask for screen access."))
    }
    const key = invitation.player
    const link = new URLSearchParams({ player: key, controller: identity.actor, key: invitation.credential })
    const display = () => window.open("/screen#" + link, "_blank", "noopener,noreferrer")
    display()
    const manual = element("button", "Open if the pop-up was blocked")
    manual.onclick = display
    const help = setTimeout(() => pair.after(manual), 1800)
    const finish = () => {
      clearInterval(wait)
      clearTimeout(help)
      manual.remove()
      pair.disabled = false
    }
    const until = Date.now() + 15_000
    const wait = setInterval(async () => {
      if (Date.now() >= until) { finish(); return fail(new Error("The screen did not connect. Try opening it again.")) }
      try {
        await client.call("player.observe@1", { key })
        finish()
        attach(key)
      } catch (error) { if (error.status !== 404) { finish(); fail(error) } }
    }, 300)
  }
  pause.onclick = () => client.call("player.control@1", { ...target, verb: "pause" }).catch(fail)
  replay.onclick = () => sender.replay(slides[index]).catch(fail)
  const key = params.get("player")
  if (key) attach(key)
  addEventListener("pagehide", () => { stop?.(); client.close() })
}
mount().catch(fail)
