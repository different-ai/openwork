import { setTimeout as holdFrame } from "node:timers/promises";
import { browserScript, captureBrowserFilm, evaluateOnSurface } from "@openwork/cdp";
import type { AppWeb } from "@openwork/env";

// Records the question proofs as a captioned film when QUESTION_UX_FILM names a
// new directory. Without it the proofs run at full speed and nothing is filmed.
export async function startQuestionFilm(app: AppWeb) {
  const directory = process.env.QUESTION_UX_FILM;
  if (!directory) return undefined;
  const film = await captureBrowserFilm(app, directory);
  return {
    caption: (text: string) => evaluateOnSurface(app, browserScript((text) => {
      const pill = document.getElementById("demo-caption") ?? document.createElement("div");
      pill.id = "demo-caption";
      pill.setAttribute("aria-hidden", "true");
      pill.textContent = text;
      pill.style.cssText = "position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:none;background:#202124;color:#fff;padding:8px 16px;border-radius:999px;font:600 14px/20px system-ui;white-space:nowrap;box-shadow:0 2px 8px #0003";
      if (!pill.isConnected) document.body.append(pill);
    }, [text])),
    hold: (ms = 2_500) => holdFrame(ms),
    stop: film.stop,
  };
}
