import { attachPlayer } from "/player.mjs"
import { signIn, fail } from "/access.mjs"
const params = new URLSearchParams(location.hash.slice(1))
const media = document.querySelector("video")
const client = signIn()
attachPlayer(client, media, {
  key: params.get("player"), asset: "demo-v1", controllers: [params.get("controller")],
  onError: () => fail(new Error("Playback stopped.")),
}).then(({ key }) => { media.dataset.instance = key }).catch(() => fail(new Error("This screen is unavailable.")))
