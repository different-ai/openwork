import { files, playerAssets } from "./assets.mjs"

export function screeningAssets(sample) {
  return new Map([...playerAssets(sample), ...files({
    "/review": "review/queue.html", "/queue.mjs": "review/queue.mjs",
    "/screen": "slides/screen.html", "/screen.mjs": "slides/screen.mjs", "/slides.css": "slides/slides.css",
    "/slides": "slides/presenter.html", "/presenter.mjs": "slides/presenter.mjs", "/cues.mjs": "slides/cues.mjs",
  })])
}
