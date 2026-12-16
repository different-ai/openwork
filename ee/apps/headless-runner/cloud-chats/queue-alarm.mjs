export const drainPrefix = "cloud-chat:drain:"
const sdkAlarmKey = "cloud-chat:sdk-alarm"
const queueAlarmKey = "cloud-chat:queue-alarm"
const interval = 1500

async function updateAlarm(tx, sdk, queue) {
  const next = Math.min(sdk ?? Infinity, queue ?? Infinity)
  if (Number.isFinite(next)) await tx.setAlarm(next)
}

export async function scheduleDrain(tx) {
  const existing = await tx.get(queueAlarmKey)
  if (existing !== undefined) return
  const next = Date.now() + interval
  await tx.put(queueAlarmKey, next)
  await updateAlarm(tx, await tx.get(sdkAlarmKey), next)
}

export function createQueueAlarm(storage) {
  const sdkStorage = new Proxy(storage, {
    get(target, key) {
      if (key === "setAlarm") return at => storage.transaction(async tx => {
        const sdk = Number(at)
        await tx.put(sdkAlarmKey, sdk)
        await updateAlarm(tx, sdk, await tx.get(queueAlarmKey))
      })
      const value = Reflect.get(target, key, target)
      return typeof value === "function" ? value.bind(target) : value
    },
  })

  function tick() {
    return storage.transaction(async tx => {
      const [sdk, queue] = await Promise.all([tx.get(sdkAlarmKey), tx.get(queueAlarmKey)])
      const now = Date.now()
      const queueDue = queue !== undefined && queue <= now
      const sdkDue = sdk !== undefined && sdk <= now
      let nextQueue = queue
      if (queueDue) {
        const tracked = await tx.list({ prefix: drainPrefix, limit: 1 })
        nextQueue = tracked.size ? now + interval : undefined
        if (nextQueue === undefined) await tx.delete(queueAlarmKey)
        else await tx.put(queueAlarmKey, nextQueue)
      }
      if (sdkDue) await tx.delete(sdkAlarmKey)
      await updateAlarm(tx, sdkDue ? undefined : sdk, nextQueue)
      return { sdkDue: sdkDue || (sdk === undefined && queue === undefined), queueDue }
    })
  }

  return { sdkStorage, tick }
}
