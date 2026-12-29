import { handlers, localFile, describe, readProject, readWav } from "/readers.mjs"
import { fail, element } from "/access.mjs"
const $ = id => document.getElementById(id)

export function download(data, type, name) {
  const link = element("a")
  link.href = URL.createObjectURL(new Blob([data], { type }))
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 3000)
}

export function viewers(identity, tracks, replace) {
  const catalog = handlers(localStorage, identity)
  const output = $("reader-output")
  let source, generation = 0
  const show = () => {
    generation++
    output.replaceChildren()
    $("installed").textContent = catalog.installed() ? "Remove FORMA viewer" : "Restore FORMA viewer"
    $("options").hidden = !source
    if (!source) return
    const { type } = source
    $("viewer").replaceChildren(...catalog.choices(type).map(item => new Option(item.label, item.id)))
    $("viewer").value = catalog.resolve(type).id
    $("default").checked = false
    $("filetype").textContent = source.link ? "HTTPS links" : type === "other" ? "other files" : "." + type
  }
  function select(input) {
    source = null
    try { if (input) source = describe(input) } catch { output.textContent = "Enter an HTTPS link without credentials."; $("options").hidden = true; generation++; return }
    show()
  }
  $("file").onchange = event => {
    $("address").value = ""
    select(event.target.files[0])
  }
  $("address").oninput = event => {
    $("file").value = ""
    select(event.target.value.trim())
  }
  $("installed").onclick = () => { catalog.install(!catalog.installed()); show() }
  $("viewer").onchange = () => { generation++; output.replaceChildren() }
  $("save-file").onclick = () => download(localFile(tracks), "application/octet-stream", "mix.forma")
  $("open").onclick = async () => {
    const token = ++generation
    output.replaceChildren()
    try {
      const { file, type, link } = source
      const { id } = catalog.resolve(type, $("viewer").value)
      const remember = $("default").checked
      if (id === "details") output.textContent = file.name + " · " + file.size.toLocaleString() + " bytes · Local file"
      if (id === "link") output.textContent = link.hostname + " · " + link.pathname
      if (id === "browser") {
        const a = element("a", "Continue to " + link.hostname + " ↗")
        Object.assign(a, { href: link.href, target: "_blank", rel: "noopener noreferrer" })
        output.append(a)
      }
      if (id === "code") {
        const text = await file.slice(0, 65536).text()
        if (token !== generation) return
        output.append(element("pre", text))
        if (file.size > 65536) output.append(element("p", "Showing the first 64 KB."))
      }
      if (id === "forma") {
        const project = await (type === "forma" ? readProject(file) : readWav(file))
        if (token !== generation) return
        catalog.resolve(type, id)
        if (tracks.some(track => track.audio) && !confirm("Replace the current takes with this file? Save the current project first if you need it.")) return
        replace(project)
        output.textContent = "Opened a local copy in FORMA."
      }
      if (remember) catalog.remember(type, id)
    } catch (error) { if (token === generation) fail(error) }
  }
  show()
}
