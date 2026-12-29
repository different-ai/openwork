export async function attachPlayer(client, media, { key = crypto.randomUUID(), asset, controllers, onError }) {
  if (media.error) throw new Error("This recording could not be opened.")
  if (media.readyState < 1) await new Promise((resolve, reject) => {
    media.addEventListener("loadedmetadata", resolve, { once: true })
    media.addEventListener("error", () => reject(new Error("This recording could not be opened.")), { once: true })
  })
  const device = await client.call("player.open@1", { key, asset, controllers, duration: media.duration })
  let applied = 0, tick = 0, end = null, reporting = false, changed = false, retired = false
  const lifetime = new AbortController()
  const watchBoundary = () => {
    if (retired || end === null) return
    if (media.currentTime >= end) {
      end = null
      media.pause()
      return
    }
    media.requestVideoFrameCallback?.(watchBoundary)
  }
  const report = async () => {
    if (retired) return
    if (end !== null && media.currentTime >= end) {
      end = null
      media.pause()
    }
    changed = true
    if (reporting) return
    reporting = true
    try {
      while (changed && !retired) {
        changed = false
        await client.call("player.report@1", {
          ...device, tick: ++tick, time: Math.min(media.currentTime, media.duration), playing: !media.paused, applied,
        }, { signal: lifetime.signal })
      }
    } catch (error) { if (!retired) stop(error) }
    finally { reporting = false }
  }
  const stop = reason => {
    if (retired) return
    retired = true
    lifetime.abort()
    unsubscribe()
    media.pause()
    if (reason) onError(reason)
  }
  for (const event of ["seeked", "play", "pause", "ended", "timeupdate"]) {
    media.addEventListener(event, report, { signal: lifetime.signal })
  }
  const unsubscribe = client.follow("player.listen@1", device, page => {
    for (const command of page.commands) {
      if (retired || command.sequence <= applied) continue
      applied = command.sequence
      end = command.end ?? null
      if (command.verb !== "play") media.pause()
      if (command.time !== undefined) media.currentTime = command.time
      if (command.verb === "play") {
        void media.play().catch(onError)
        watchBoundary()
      }
      void report()
    }
  }, stop, { interval: 120 })
  return {
    key, asset,
    async close() {
      stop()
      await client.call("player.close@1", device)
    },
  }
}
