export function cue(client, target, { event, start, end }) {
  return client.call("player.control@1", { ...target, verb: "play", time: start, end }, { request: event })
}

export function deck(client, target) {
  let last
  return {
    show(index, slide) {
      if (!last || index !== last.index) last = { index, event: crypto.randomUUID() }
      return cue(client, target, { event: last.event, start: slide.start, end: slide.end })
    },
    replay(slide) { return cue(client, target, { event: crypto.randomUUID(), ...slide }) },
  }
}
