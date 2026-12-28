import { digest, fingerprint } from "../../../../packages/module-host/index.mjs"
import { id, z, pack, provide, fields, write, version, key, current, check } from "../contracts.mjs"
import { controls, stage, model, dispatch } from "./profile.mjs"

function access(ctx, { key }) {
  const record = current(ctx, "designs", key)
  return record.value.owner === ctx.identity.actor || record.value.reviewers.includes(ctx.identity.actor)
}
const owner = (ctx, { key }) => current(ctx, "designs", key).value.owner === ctx.identity.actor
const guard = { only: access }
const imageKey = (key, revision) => fingerprint({ key, revision })

export const studio = pack("studio", {
  controls: fields("Read available parameters and physical units", {}, () => controls),
  choose: write("Save a design revision", {
    ...version, model, reviewers: z.array(id).max(20).default([]),
  }, (ctx, { key, revision, model, reviewers }) => {
    const row = ctx.put("designs", key, revision, {
      owner: ctx.identity.actor, model, reviewers, digest: fingerprint(model),
    }, { kind: "selected" })
    return { key: row.key, revision: row.revision, digest: row.value.digest }
  }, { only: (ctx, input) => !ctx.get("designs", input.key) || owner(ctx, input) }),
  open: fields("Read the current design and completed versions", key, (ctx, { key }) => {
    const row = current(ctx, "designs", key)
    const assets = ctx.get("catalog", key)?.value ?? []
    return { ...row, assets, selected: assets.find(item => item.revision === row.revision) ?? null }
  }, guard),
  render: provide("Send this exact revision to the approved renderer", {
    ...version, ceiling: dispatch.shape.ceiling,
  }, async (ctx, { key, revision, ceiling }) => {
    const selection = ctx.atomic(tx => {
      const row = current(tx, "designs", key)
      check(row.revision === revision, "stale_revision", "Select the latest design first.", 409)
      const { digest, model } = row.value
      return stage.parse({ key, revision, digest, model })
    })
    const operation = fingerprint({ org: ctx.identity.org, source: selection })
    const response = await ctx.invoke("render", { operation, source: selection, ceiling })
    const bytes = Buffer.from(response.png, "base64")
    check(bytes.readUInt32BE(0) === 0x89504e47, "invalid_image")
    const ref = { key, revision, digest: selection.digest, content: digest(bytes), cents: response.cents, provider: response.provider }
    return ctx.atomic(tx => {
      const row = current(tx, "designs", key)
      const asset = imageKey(key, revision)
      const catalog = tx.get("catalog", key)
      if (!tx.get("images", asset)) {
        tx.put("images", asset, 0, { ref, png: response.png, model: selection.model })
        const records = [...(catalog?.value ?? []), ref].sort((a, b) => b.revision - a.revision)
        tx.put("catalog", key, catalog?.revision ?? 0, records, { kind: "rendered", revision })
      }
      return { ref: tx.get("images", asset).value.ref, selected: row.revision === revision }
    })
  }, { only: owner, cache: false }),
  asset: fields("Open an authorized version of a rendered asset", version,
    (ctx, { key, revision }) => current(ctx, "images", imageKey(key, revision)).value, guard),
})
