export function transcript(client, target, segments, render, fail) {
  let active = -1
  const stop = client.follow("player.observe@1", { key: target.key }, status => {
    if (status.asset !== target.asset) return fail(new Error("The recording changed."))
    const current = segments.findIndex(({ start, end }) => start <= status.time && status.time < end)
    if (current !== active) {
      active = current
      render(current, status)
    }
  }, fail, { interval: 165 })
  return {
    select: index => client.call("player.control@1", { ...target, verb: "seek", time: segments[index].start }),
    stop,
  }
}
