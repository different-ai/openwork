import { fail } from "/access.mjs"
const $ = id => document.getElementById(id)
export function settings({ name, audio, takeId, gain, semitones, vocoder }) {
  return { name, level: Math.round(gain * 100), semitones, vocoder, take: audio ? { id: takeId, frames: audio.length } : null }
}
const summary = track => track.name + " at " + track.level + "%, " + track.semitones + " st" + (track.vocoder ? " with vocoder" : "")

export function collaboration(client, tracks, refresh) {
  let key, base, incoming, busy = false
  function reset() {
    key = crypto.randomUUID()
    base = incoming = null
    $("changes").hidden = $("reference").hidden = true
    $("sync").textContent = "Local project"
    $("delegate").checked = false
  }
  function adopt(row) {
    base = row
    incoming = null
    $("changes").hidden = true
    $("delegate").checked = row.value.collaborate
    $("reference").hidden = false
    $("reference").textContent = "Project " + row.key
    $("sync").textContent = "Revision " + row.revision + " saved by " + row.value.by
  }
  function controls(active, any) {
    $("publish").disabled = active || busy || !any || Boolean(incoming)
    $("check").disabled = active || busy || !base
    $("merge").disabled = $("fork").disabled = $("delegate").disabled = active || busy
    return busy
  }
  function review(remote) {
    if (remote.revision === base?.revision) {
      $("sync").textContent = "Up to date with revision " + remote.revision
      return
    }
    const ours = tracks.map(settings)
    const changed = remote.value.tracks.filter((other, i) => {
      const before = base?.value.tracks[i]
      return !before || ["level", "semitones", "vocoder"].some(k => other[k] !== before[k])
    })
    const canMerge = base && remote.value.tracks.every((track, i) =>
      track.take?.id === base.value.tracks[i].take?.id && (!changed.includes(track) || track.take?.id === ours[i].take?.id))
    $("sync").textContent = remote.value.by + " saved revision " + remote.revision + ". Your takes are safe."
    $("comparison").textContent = canMerge ?
      (changed.length ? changed.map(track => summary(ours.find(t => t.name === track.name)) + " → " + summary(track)).join(" · ") + "." : "The settings match.") +
        (remote.value.collaborate ? " Agent editing is enabled." : " Agent editing is disabled.") :
      "The takes differ. Save your recordings as a new project to keep both versions."
    incoming = { remote, changed, canMerge }
    $("merge").hidden = !canMerge
    $("changes").hidden = false
  }
  async function request(save) {
    if (busy) return
    busy = true
    refresh()
    try {
      if (save) {
        try {
          const result = await client.call("forma.save@1", {
            key, revision: base?.revision ?? 0, tracks: tracks.map(settings), collaborate: $("delegate").checked,
          })
          adopt(result)
          return
        } catch (error) { if (error.code !== "conflict") throw error }
      }
      review(await client.call("forma.open@1", { key }))
    } catch (error) { fail(error) }
    finally { busy = false; refresh() }
  }
  $("publish").onclick = () => request(true)
  $("check").onclick = () => request(false)
  $("merge").onclick = () => {
    if (!incoming?.canMerge) return
    for (const { name, level, semitones, vocoder } of incoming.changed) {
      Object.assign(tracks.find(t => t.name === name), { gain: level / 100, semitones, vocoder })
    }
    adopt(incoming.remote)
    $("sync").textContent = "Reviewed revision " + base.revision + ". Save to include your local changes."
    refresh()
  }
  $("fork").onclick = () => { reset(); refresh() }
  $("sharing").hidden = false
  reset()
  return { reset, controls, get locked() { return busy || Boolean(incoming) } }
}
