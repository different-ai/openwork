import { digest, issueSecret } from "../../../../packages/module-host/index.mjs"
import { z, id, rev, key, fields, write, pack, check, current, next } from "../contracts.mjs"

const seconds = z.number().min(0).max(86_400)
const lease = z.string().length(43)
const device = { ...key, lease }
const owns = (ctx, { key, lease }) => {
  const player = current(ctx, "devices", key).value
  return player.owner === ctx.identity.actor && player.hash === digest(lease) && !player.closed
}
const controls = (ctx, { key }) => {
  const player = current(ctx, "devices", key).value
  return !player.closed && player.controllers.includes(ctx.identity.actor)
}

export const player = pack("player", {
  open: write("Register a playback instance", { ...key, asset: id, duration: seconds, controllers: z.array(id).min(1).max(16) },
    (ctx, { key, asset, duration, controllers }) => {
      const token = issueSecret()
      ctx.put("devices", key, 0, {
        owner: ctx.identity.actor, controllers, hash: digest(token), asset, duration, time: 0, playing: false,
        highest: 0, applied: 0, commands: [], closed: false,
      })
      return { key, lease: token }
    }),
  observe: fields("Read the position of one player", { ...key, cursor: rev.optional() }, (ctx, { key }) => {
    const { asset, duration, time, playing, applied } = current(ctx, "devices", key).value
    return { key, asset, duration, time, playing, applied }
  }, { only: controls }),
  control: write("Seek, play a range or pause", {
    ...key, asset: id, verb: z.enum(["seek", "play", "pause"]), time: seconds.optional(), end: seconds.optional(),
  }, (ctx, input) => {
    const row = current(ctx, "devices", input.key)
    const state = row.value
    check(state.asset === input.asset, "wrong_asset", "The selected recording has changed.", 409)
    const { verb, time, end } = input
    check((verb === "pause" ? time === undefined : time !== undefined && time < state.duration) &&
      (end === undefined || (verb === "play" && end > time && end <= state.duration)), "invalid_range")
    const sequence = state.highest + 1
    const commands = state.commands.filter(c => c.until > ctx.now)
    check(commands.length < 32, "busy", "Wait for the player to catch up.", 429)
    commands.push({ sequence, verb, time, end, until: ctx.now + 10_000 })
    next(ctx, "devices", row, { highest: sequence, commands })
    return { key: input.key, sequence }
  }, { only: controls }),
  listen: fields("Read unacknowledged player commands", { ...device, cursor: rev.default(0) }, (ctx, { key, cursor }) => {
    const { commands } = current(ctx, "devices", key).value
    const pending = commands.filter(command => command.sequence > cursor && command.until > ctx.now)
    return { commands: pending, cursor: pending.at(-1)?.sequence ?? cursor }
  }, { only: owns }),
  report: write("Report playback and acknowledge commands", { ...device, applied: rev, time: seconds, playing: z.boolean(), tick: rev },
    (ctx, { key, applied, time, playing, tick }) => {
      const row = current(ctx, "devices", key)
      const state = row.value
      check(applied <= state.highest && time <= state.duration, "invalid_position")
      if (tick > (state.tick ?? -1) && applied >= state.applied) {
        next(ctx, "devices", row, { applied, tick, time, playing, commands: state.commands.filter(c => c.sequence > applied) })
      }
      return { key }
    }, { only: owns }),
  close: write("Retire a playback instance", device, (ctx, { key }) => {
    next(ctx, "devices", current(ctx, "devices", key), { closed: true, commands: [] })
    return { key }
  }, { only: owns }),
})
