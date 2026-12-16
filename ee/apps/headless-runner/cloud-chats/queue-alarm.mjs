const sdkAlarmKey = "cloud-chat:sdk-alarm"
const queueAlarmKey = "cloud-chat:queue-alarm"
const interval = 1500

export function createQueueAlarm(storage) {
  let tail = Promise.resolve()
  function serialize(action) {
    const result = tail.then(action)
    tail = result.catch(() => {})
    return result
  }

  async function updateAlarm() {
    const [sdk, queue] = await Promise.all([storage.get(sdkAlarmKey), storage.get(queueAlarmKey)])
    const next = Math.min(sdk ?? Infinity, queue ?? Infinity)
    if (Number.isFinite(next)) await storage.setAlarm(next)
  }

  const sdkStorage = new Proxy(storage, {
    get(target, key) {
      if (key === "setAlarm") return at => serialize(async () => {
        await storage.put(sdkAlarmKey, Number(at))
        await updateAlarm()
      })
      const value = Reflect.get(target, key, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })

  function arm() {
    return serialize(async () => {
      const next = await storage.get(queueAlarmKey)
      if (next !== undefined) return
      await storage.put(queueAlarmKey, Date.now() + interval)
      await updateAlarm()
    })
  }

  function tick() {
    return serialize(async () => {
      const [sdk, queue] = await Promise.all([storage.get(sdkAlarmKey), storage.get(queueAlarmKey)])
      const now = Date.now()
      const queueDue = queue !== undefined && queue <= now
      const sdkDue = sdk !== undefined && sdk <= now
      if (queueDue) await storage.delete(queueAlarmKey)
      if (sdkDue) await storage.delete(sdkAlarmKey)
      await updateAlarm()
      return { sdkDue: sdkDue || (sdk === undefined && queue === undefined), queueDue }
    })
  }

  return { sdkStorage, arm, tick }
}
