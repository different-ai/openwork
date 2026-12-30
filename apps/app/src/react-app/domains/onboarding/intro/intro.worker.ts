import { Film } from "./film";
import type { IntroCommand, IntroReport } from "./messages";

let film: Film | null = null;

const report = (message: IntroReport) => self.postMessage(message);

function start({ canvas, viewport, dark, surface }: Extract<IntroCommand, { type: "start" }>) {
  const opened = Film.open(canvas, viewport, dark, surface);
  if (!opened) return report("unsupported");
  film = opened;
  let last = performance.now();
  let drawn = false;
  const frame = (now: number) => {
    opened.draw(Math.max(0, now - last) / 1000);
    last = now;
    if (!drawn) report("drawn");
    drawn = true;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

self.onmessage = ({ data }: MessageEvent<IntroCommand>) => {
  switch (data.type) {
    case "start": return start(data);
    case "resize": return film?.resize(data.viewport);
    case "scene": return film?.cut(data.scene);
    case "pointer": return film?.point(data.x, data.y);
    case "press": return film?.press(data.x, data.y);
    case "land": return film?.land(data.from, data.seconds);
  }
};
