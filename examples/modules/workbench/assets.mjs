import { readFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { extname } from "node:path"

const types = { ".html": "text/html; charset=utf-8", ".mjs": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml" }

export function files(paths) {
  return new Map(Object.entries(paths).map(([url, local]) => [
    url, { type: types[extname(local)], body: readFileSync(new URL(local, import.meta.url)) },
  ]))
}

let silent
export function sampleMovie() {
  silent ??= execFileSync("ffmpeg", [
    "-v", "error", "-f", "lavfi", "-i",
    "gradients=s=640x360:r=24:d=8:c0=0x133C57:c1=0x53CFBE:c2=0x153469:c3=0xA9E8C0:n=4:type=spiral:speed=0.055:seed=2",
    "-an", "-c:v", "libx264", "-threads", "2", "-bf", "0", "-pix_fmt", "yuv420p", "-g", "24", "-movflags", "frag_keyframe+empty_moov+default_base_moof",
    "-f", "mp4", "pipe:1",
  ], { maxBuffer: 6_000_000 })
  return { type: "video/mp4", body: silent }
}

export function playerAssets(sample) {
  const assets = files({
    "/client.mjs": "../../../packages/module-host/client.mjs",
    "/player.mjs": "player/adapter.mjs",
    "/transcript.mjs": "transcript.mjs",
    "/transcript": "web/transcript.html",
    "/transcript-view.mjs": "web/transcript-view.mjs",
    "/access.mjs": "web/access.mjs",
    "/base.css": "web/base.css",
  })
  assets.set("/recording.mp4", sample ? { type: "video/mp4", body: sample } : sampleMovie())
  return assets
}
