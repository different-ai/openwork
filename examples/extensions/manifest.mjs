// Print an editable extension set, without installing it. All arguments are public identifiers.
// node manifest.mjs mixer
// node manifest.mjs home emc_... PUBLIC_KEY gwm_...
const [view = "mixer", connectionId, publicKey, model, audio, image] = process.argv.slice(2)
if (!["mixer", "home"].includes(view)) throw new Error("Choose mixer or home")
const remote = Boolean(connectionId && publicKey)
if (Boolean(connectionId) !== Boolean(publicKey) || (view === "home" && !remote)) {
  throw new Error("Supply the Connect connection ID and the backend's public key")
}

const tools = []
if (model) tools.push({ name: "guide", title: "Studio guide", operation: "text", model, backend: remote })
if (audio) tools.push({ name: "listen", title: "Transcribe", operation: "audio", model: audio })
if (image) tools.push({ name: "draw", title: "Generate image", operation: "image", model: image })

const studio = {
  id: "studio",
  release: view === "home" ? "one" : "two",
  ...(remote ? { endpoint: { connectionId, publicKey }, attachments: "remote" } : {}),
  tools,
  views: {
    composer: "combined",
    session: view === "home" ? {
      title: "Home", layout: "rooms",
      items: [{ label: "Desk lamp", toggle: "desk-lamp" }, { label: "Evening", command: "Set the room for reading." }],
    } : {
      title: "Vocal studio", layout: "mixer",
      items: [
        { label: "Review balance", command: "How can I balance these voices?" },
        { label: "Suggest harmonies", command: "Suggest a harmony exercise." },
      ],
    },
  },
}
const inventory = { id: "inventory", release: "one", views: { library: "compact", artifacts: "gallery" } }
console.log(JSON.stringify([studio, inventory], null, 2))
