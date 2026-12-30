import { MARK_PATHS, MARK_VIEW_BOX } from "./mark-path";

const SIZE = 1024;

export function drawAtlas(): OffscreenCanvas | null {
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.fillStyle = "#fff";
  const scale = 400 / MARK_VIEW_BOX.height;
  context.translate(256 - (MARK_VIEW_BOX.width * scale) / 2, 768 - 200);
  context.scale(scale, scale);
  context.translate(-MARK_VIEW_BOX.x, -MARK_VIEW_BOX.y);
  for (const path of MARK_PATHS) context.fill(new Path2D(path), "evenodd");
  return canvas;
}
