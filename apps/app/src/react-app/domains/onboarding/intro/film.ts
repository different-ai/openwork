import { drawAtlas } from "./atlas";
import { SCENES, type Scene, type ScreenRect, type Viewport } from "./messages";
import { VERTEX } from "./common.glsl";
import { KEYS } from "./keys.glsl";
import { PLACES } from "./places.glsl";
import { PRINT } from "./print.glsl";
import { TOWERS } from "./towers.glsl";

const BLEND_SECONDS = 0.55;
const FOCUS_IN_SECONDS = 1.1;
const SHARPEST = 0.62;
const SOFTEST = 0.3;
const TOUCHES = 8;
const TOUCH_SPACING = 0.05;
const UNTOUCHED = 99;
const CHAT = SCENES.indexOf("chat");
const PLAY = SCENES.indexOf("play");
const SIGNAL_SECONDS = 1.1;

type Shots = { places: Program; chat: Program; play: Program };
type Take = { scene: number; since: number };
type Touch = { x: number; y: number; at: number; strength: number };

type Program = { use: () => void; at: (name: string) => WebGLUniformLocation | null };

function compile(gl: WebGL2RenderingContext, fragment: string): Program | null {
  const program = gl.createProgram();
  for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  const known = new Map<string, WebGLUniformLocation | null>();
  return {
    use: () => gl.useProgram(program),
    at: (name) => {
      if (!known.has(name)) known.set(name, gl.getUniformLocation(program, name));
      return known.get(name) ?? null;
    },
  };
}

function readColor(color: string): [number, number, number] {
  const context = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
  if (!context) return [1, 1, 1];
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const [red = 255, green = 255, blue = 255] = context.getImageData(0, 0, 1, 1).data;
  return [red / 255, green / 255, blue / 255];
}

export class Film {
  private time = 0;
  private previous = { scene: 0, since: 0 };
  private current = { scene: 0, since: 0 };
  private pointer = { x: 0, y: 0 };
  private steered = { x: 0, y: 0 };
  private touches: Touch[] = [];
  private readonly touched = new Float32Array(TOUCHES * 4);
  private landing: { at: number; seconds: number; x: number; y: number } | null = null;
  private detail = SHARPEST;
  private pace = 1 / 60;
  private readonly paper: [number, number, number];

  private constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly shots: Shots,
    private readonly print: Program,
    private readonly shot: WebGLTexture,
    private readonly target: WebGLFramebuffer,
    private viewport: Viewport,
    private readonly dark: boolean,
    surface: string,
  ) {
    this.paper = readColor(surface);
    this.fit();
  }

  static open(canvas: OffscreenCanvas, viewport: Viewport, dark: boolean, surface: string): Film | null {
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, powerPreference: "high-performance" });
    const atlas = drawAtlas();
    if (!gl || !atlas) return null;
    const places = compile(gl, PLACES);
    const chat = compile(gl, TOWERS);
    const play = compile(gl, KEYS);
    const print = compile(gl, PRINT);
    if (!places || !chat || !play || !print) return null;
    gl.bindVertexArray(gl.createVertexArray());
    const words = gl.createTexture();
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, words);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const shot = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, shot);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return new Film(gl, { places, chat, play }, print, shot, gl.createFramebuffer(), viewport, dark, surface);
  }

  resize(viewport: Viewport) {
    this.viewport = viewport;
    this.fit();
  }

  cut(scene: Scene) {
    this.previous = this.current;
    this.current = { scene: SCENES.indexOf(scene), since: this.time };
    this.touches = [];
  }

  point(x: number, y: number) {
    this.pointer = { x: (x / this.viewport.width) * 2 - 1, y: 1 - (y / this.viewport.height) * 2 };
    const across = x / this.viewport.width;
    const up = 1 - y / this.viewport.height;
    const [last] = this.touches;
    if (!last || Math.hypot(across - last.x, up - last.y) > TOUCH_SPACING) this.touch(across, up, 0.7);
  }

  press(x: number, y: number) {
    this.touch(x / this.viewport.width, 1 - y / this.viewport.height, 1);
  }

  private touch(x: number, y: number, strength: number) {
    const [last] = this.touches;
    if (this.current.scene === CHAT && last && this.time - last.at < SIGNAL_SECONDS) return;
    this.touches = [{ x, y, at: this.time, strength }, ...this.touches].slice(0, TOUCHES);
  }

  private readTouches() {
    for (let index = 0; index < TOUCHES; index += 1) {
      const touch = this.touches[index];
      this.touched.set(touch ? [touch.x, touch.y, this.time - touch.at, touch.strength] : [0, 0, UNTOUCHED, 0], index * 4);
    }
    return this.touched;
  }

  land(from: ScreenRect | null, seconds: number) {
    const { width, height } = this.viewport;
    const x = from ? (from.x + from.width / 2) / width : 0.5;
    const y = from ? 1 - (from.y + from.height / 2) / height : 0.5;
    this.landing = { at: this.time, seconds, x, y };
  }

  draw(elapsed: number) {
    this.keepPace(elapsed);
    this.time += Math.min(elapsed, 0.05);
    const { gl, time, current, previous, print, viewport } = this;
    const near = 1 - Math.exp(-elapsed * 3);
    this.steered.x += (this.pointer.x - this.steered.x) * near;
    this.steered.y += (this.pointer.y - this.steered.y) * near;
    const age = time - current.since;
    const { width, height } = this.shotSize();

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.viewport(0, 0, width, height);
    const arrived = current.scene === previous.scene ? 1 : Math.min(1, age / BLEND_SECONDS);
    if (arrived < 1) this.expose(previous, 1);
    this.expose(current, arrived);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    print.use();
    gl.uniform2f(print.at("resolution"), gl.canvas.width, gl.canvas.height);
    gl.uniform1f(print.at("ratio"), viewport.ratio);
    gl.uniform1f(print.at("focus"), this.focus(age));
    gl.uniform1f(print.at("time"), time);
    gl.uniform1f(print.at("night"), this.dark ? 1 : 0);
    gl.uniform1f(print.at("reveal"), this.reveal());
    gl.uniform2f(print.at("origin"), this.landing?.x ?? 0.5, this.landing?.y ?? 0.5);
    gl.uniform3f(print.at("paper"), ...this.paper);
    gl.uniform1i(print.at("shot"), 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  private expose(take: Take, opacity: number) {
    const { gl } = this;
    const { width, height } = this.shotSize();
    const shot = take.scene === CHAT ? this.shots.chat : take.scene === PLAY ? this.shots.play : this.shots.places;
    shot.use();
    gl.uniform2f(shot.at("resolution"), width, height);
    gl.uniform2f(shot.at("pointer"), this.steered.x, this.steered.y);
    gl.uniform1i(shot.at("scene"), take.scene);
    gl.uniform1f(shot.at("clock"), this.time - take.since);
    gl.uniform1f(shot.at("night"), this.dark ? 1 : 0);
    gl.uniform1f(shot.at("opacity"), opacity);
    gl.uniform4fv(shot.at("touches"), this.readTouches());
    gl.uniform1i(shot.at("atlas"), 1);
    if (opacity < 1) gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.BLEND);
  }

  private reveal() {
    if (!this.landing) return 0;
    const passed = Math.min(1, (this.time - this.landing.at) / this.landing.seconds);
    return passed * passed * (3 - 2 * passed);
  }

  private focus(age: number) {
    if (this.current.scene === 0 || this.landing) return 0;
    const seen = Math.min(1, Math.max(0, (age - 0.3) / FOCUS_IN_SECONDS));
    const leaving = this.current.scene === SCENES.length - 1 ? 0 : Math.min(1, Math.max(0, (age - 2.85) / 0.45));
    return seen * seen * (3 - 2 * seen) * (1 - leaving);
  }

  private keepPace(elapsed: number) {
    this.pace += (Math.min(elapsed, 0.1) - this.pace) * 0.06;
    if (this.pace < 1 / 42 || this.detail <= SOFTEST) return;
    this.detail = Math.max(SOFTEST, this.detail * 0.78);
    this.pace = 1 / 60;
    this.fit();
  }

  private shotSize() {
    return {
      width: Math.max(1, Math.round(this.viewport.width * this.detail)),
      height: Math.max(1, Math.round(this.viewport.height * this.detail)),
    };
  }

  private fit() {
    const { gl, viewport } = this;
    gl.canvas.width = Math.round(viewport.width * viewport.ratio);
    gl.canvas.height = Math.round(viewport.height * viewport.ratio);
    const { width, height } = this.shotSize();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.shot);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.shot, 0);
  }
}
