import { signIn, element, fail } from "/access.mjs"
const $ = name => document.querySelector("#" + name)
const client = signIn()
const local = location.pathname === "/lighting"
const key = "ceramics"
const labels = { window: "Window light", amber: "Amber rim", moon: "Moonlight" }
const urls = []
const status = text => { $("status").textContent = text }
const clear = () => {
  $("views").replaceChildren()
  while (urls.length) URL.revokeObjectURL(urls.pop())
}
const money = cents => "$" + (cents / 100).toFixed(2)
function tile(png, title, note, active = false) {
  const url = URL.createObjectURL(new Blob([Uint8Array.from(atob(png), c => c.charCodeAt(0))], { type: "image/png" }))
  urls.push(url)
  const box = element("article", undefined, active ? "panel active" : "panel")
  const image = element("img")
  image.src = url
  image.alt = title
  const controls = element("div", undefined, "row")
  box.append(image, element("h3", title), element("p", note, "subtle"), controls)
  $("views").append(box)
  return { controls, url }
}
const target = ({ object, revision, scene }) => ({ object, revision, scene })
async function run(message, operation) {
  const buttons = [...document.querySelectorAll("button,select,input")]
  buttons.forEach(control => { control.disabled = true })
  document.querySelector("[role=alert]").hidden = true
  status(message)
  try { await operation() } catch (error) {
    status("Try again")
    fail(error)
  } finally { buttons.forEach(control => { control.disabled = false }) }
}
async function lighting() {
  let selected
  const update = scene => {
    selected = target(scene)
    $("object").value = scene.object
    $("context").textContent = "Scene revision " + scene.revision + " · " + labels[scene.light] + " · " + scene.energy + " W"
    status("Local Blender")
  }
  update(await client.call("lighting.inspect@1"))
  $("tools").hidden = false
  $("subtitle").textContent = "Lighting treatments"
  $("object").onchange = () => run("Selecting…", async () => {
    clear()
    update(await client.call("lighting.select@1", { object: $("object").value }))
  })
  $("produce").textContent = "Compare three lights"
  $("produce").onclick = () => run("Rendering…", async () => {
    clear()
    update(await client.call("lighting.inspect@1"))
    const result = await client.call("lighting.compare@1", selected)
    update(result)
    for (const [light, png] of Object.entries(result.images)) {
      const { controls } = tile(png, labels[light], result.object + " · revision " + result.revision)
      const apply = element("button", "Apply " + labels[light].toLowerCase())
      apply.onclick = () => run("Applying…", async () => {
        const applied = await client.call("lighting.apply@1", { ...target(result), preview: result.preview, light })
        update(applied)
        clear()
        tile(png, labels[light], "Applied to " + applied.object + " · revision " + applied.revision, true)
      })
      controls.append(apply)
    }
  })
}
async function design(operations) {
  let revision = 0
  const canEdit = operations.some(op => op.action === "studio.choose@1") && operations.some(op => op.action === "studio.render@1")
  const fields = new Map()
  if (canEdit) {
    for (const control of await client.call("studio.controls@1")) {
      const label = element("label", control.label + (control.unit === "mm" ? " (mm)" : ""))
      const input = element("input")
      Object.assign(input, { type: "number", min: control.min, max: control.max, value: control.initial, required: true })
      fields.set(control.key, input)
      label.append(input)
      $("dimensions").append(label)
    }
    $("tools").hidden = false
  }
  $("subtitle").textContent = "Rendered versions"
  $("context").textContent = canEdit ? "The price must be guaranteed before work starts." : "Shared for review"
  const refresh = async () => {
    let state
    try { state = await client.call("studio.open@1", { key }) }
    catch (error) {
      if (error.code !== "not_found") throw error
      status(canEdit ? "New design" : "Waiting for a render")
      if (!canEdit) $("views").replaceChildren(element("p", "The first shared render will appear here. Refresh to check for a new version.", "subtle"))
      return
    }
    revision = state.revision
    const model = state.value.model
    $("object").value = model.object
    for (const [name, input] of fields) input.value = model.dimensions[name]
    const versions = await Promise.all(state.assets.slice(0, 9).map(ref => client.call("studio.asset@1", { key, revision: ref.revision })))
    clear()
    for (const { ref, png, model } of versions) {
      const { diameter, height, flutes } = model.dimensions
      const title = model.object + " · v" + ref.revision
      const note = diameter + " × " + height + " mm · " + flutes + " flutes"
      const { controls, url } = tile(png, title, note, revision === ref.revision)
      const link = element("a", "Save PNG")
      link.href = url
      link.download = key + "-v" + ref.revision + ".png"
      controls.append(link, element("span", ref.provider + " · " + money(ref.cents), "subtle"))
    }
    status("Revision " + revision + (state.selected ? " · Ready" : " · Saved"))
  }
  $("produce").textContent = "Render · $8 cap"
  $("produce").onclick = () => {
    for (const field of fields.values()) if (!field.reportValidity()) return
    void run("Rendering…", async () => {
      const dimensions = { unit: "mm" }
      for (const [name, input] of fields) dimensions[name] = input.valueAsNumber
      const model = { dimensions, object: $("object").value, light: "window" }
      const saved = await client.call("studio.choose@1", { key, revision, model, reviewers: ["reviewer"] })
      revision = saved.revision
      await client.call("studio.render@1", { key, revision, ceiling: 800 })
      await refresh()
    })
  }
  await refresh()
}
document.querySelector("h1").textContent = local ? "Scene lighting" : "Vessel workshop"
$("other").textContent = local ? "Open workshop" : "Open scene lighting"
$("other").href = local ? "/studio" : "/lighting"
try {
  const { operations } = await client.discover()
  if (!operations.some(op => op.action === (local ? "studio.open@1" : "lighting.inspect@1"))) $("other").hidden = true
  if (local) await lighting()
  else await design(operations)
  $("produce").disabled = false
} catch (error) { fail(error); status("Unavailable") }
addEventListener("pagehide", () => { clear(); client.close() })
