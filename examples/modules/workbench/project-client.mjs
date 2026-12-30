export function projectView(render, failure) {
  let cancel, epoch = 0
  function clear() {
    epoch++
    cancel?.()
    cancel = null
    render(null)
  }
  return {
    clear,
    select(client, key) {
      clear()
      const current = epoch
      let events = []
      cancel = client.follow("projects.open@1", { key }, page => {
        if (epoch !== current) return
        events = [...events, ...(page.events ?? [])].slice(-5)
        render({ ...page, events })
      }, error => {
        if (epoch === current) { clear(); failure(error) }
      }, { interval: 250 })
    },
  }
}
