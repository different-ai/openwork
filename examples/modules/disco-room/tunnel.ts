import { type Id, type Score, type Song, clamp, mod, COLORS } from "./score"
import { type Transport } from "./sound"

type Ctx = CanvasRenderingContext2D
type Sprite = HTMLCanvasElement
type Palette = [string, string, string, string, string, string]
const themes: Record<Score["scene"], Palette> = {
  Bloom: ["#29143f", "#602363", "#b44994", "#f86ba5", "#ffb2c8", "#ffedcb"],
  Orchid: ["#100d21", "#2c184f", "#613290", "#af4eab", "#fc8cae", "#ffe6dc"],
  Lagoon: ["#071525", "#10294a", "#134d7b", "#247c9d", "#50cdbd", "#e7ffff"],
  Ember: ["#20101f", "#471b39", "#843251", "#c34c51", "#ff9760", "#fff1c8"],
  Dusk: ["#0b111e", "#1b2346", "#343b7f", "#595ec5", "#9991fa", "#ffeaff"],
}
const PI = Math.PI, T = 2 * PI
const rnd = (i: number) => mod(Math.sin(i * 12.9898 + 78.233) * 43758.5453, 1)
function color(rgb: string, alpha: number) {
  return rgb + Math.round(clamp(alpha, 0, 1) * 255).toString(16).padStart(2, "0")
}
function gradient(g: CanvasGradient, stops: [number, string][]) {
  for (const [v, c] of stops) g.addColorStop(v, c)
  return g
}
function round(c: Ctx, x: number, y: number, w: number, h: number, r: number) {
  c.beginPath();
  c.roundRect(x, y, w, h, Math.max(0, Math.min(r, h / 2, w / 2)));
  c.closePath()
}
function sheet(w: number, h: number, paint: (c: Ctx) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h
  const c = canvas.getContext("2d")!;
  paint(c)
  return canvas
}
function glow(c: Ctx, x: number, y: number, r: number, tint: string, bright: number) {
  const g = c.createRadialGradient(x, y, 0, x, y, r)
  g.addColorStop(0, color(tint, bright))
  g.addColorStop(.28, color(tint, bright * .64))
  g.addColorStop(1, color(tint, 0))
  c.fillStyle = g;
  c.fillRect(x - r, y - r, r * 2, r * 2)
}
function coin(tint: string, shadow: string, core: string): Sprite {
  return sheet(300, 300, c => {
    c.translate(150, 150)
    glow(c, 0, 0, 150, tint, .5)
    for (let i = 10; i >= 0; i -= 2) {
      c.beginPath();
      c.arc(i * .97, 2 + i * .6, 103, 0, T)
      c.fillStyle = gradient(c.createLinearGradient(-55, -95, 20, 104), [[0, "#fff9e9"], [.15, tint], [.44, shadow], [.7, tint], [1, shadow]])
      c.fill()
    }
    c.beginPath();
    c.arc(0, 0, 102, 0, T)
    c.fillStyle = gradient(c.createRadialGradient(-40, -54, 1, 6, 4, 110), [[0, "#ffffff"], [.12, core], [.53, tint], [.83, shadow], [.92, tint], [1, core]])
    c.fill();
    c.strokeStyle = color(core, .96);
    c.lineWidth = 2.8;
    c.stroke()
    c.save();
    c.clip()
    const finish = c.createConicGradient(-2.7, 0, 0)
    for (let i = 0; i <= 8; i++)finish.addColorStop(i / 8, i % 2 === 1 ? "#fffdec48" : "#fffdec00")
    c.fillStyle = finish;
    c.fillRect(-103, -103, 206, 206)
    c.rotate(-.54)
    c.beginPath();
    c.ellipse(-15, -62, 67, 19, 0, 0, T);
    c.fillStyle = "#fffbe946";
    c.fill()
    c.beginPath();
    c.ellipse(0, 0, 84, 84, 0, 0, T);
    c.lineWidth = 1.2;
    c.strokeStyle = "#fff8e442";
    c.stroke()
    c.restore()
    c.beginPath();
    c.arc(0, 0, 98, 3.42, 4.61);
    c.strokeStyle = "#fffbeac9";
    c.lineWidth = 4;
    c.stroke()
    glow(c, -55, -79, 29, "#fffdee", .94)
  })
}
function block(front: string, top: string, side: string): Sprite {
  return sheet(352, 182, c => {
    c.translate(176, 86)
    c.shadowColor = front;
    c.shadowBlur = 31
    round(c, -139, -50, 278, 112, 28);
    c.fillStyle = side;
    c.fill()
    c.shadowBlur = 0
    for (let i = 14; i >= 0; i--) {
      round(c, -139, -55 + i, 278, 103, 25)
      c.fillStyle = gradient(c.createLinearGradient(-139, 6, 139, 6), [[0, front], [.1, side], [.28, front], [.9, side], [1, front]])
      c.fill()
    }
    round(c, -140, -58, 280, 102, 25)
    c.fillStyle = gradient(c.createLinearGradient(-14, -63, 13, 57), [[0, top], [.29, front], [.68, front], [1, side]])
    c.fill();
    c.lineWidth = 2.4;
    c.strokeStyle = top;
    c.stroke()
    c.save();
    c.clip()
    c.beginPath();
    c.moveTo(-150, 1);
    c.quadraticCurveTo(-35, 15, 142, -49);
    c.lineTo(145, -70);
    c.lineTo(-155, -70);
    c.closePath()
    c.fillStyle = "#ffffff35";
    c.fill();
    c.restore()
    round(c, -124, -52, 234, 5, 3);
    c.fillStyle = "#ffffff97";
    c.fill()
  })
}
const spark = () => sheet(100, 100, c => {
  glow(c, 50, 50, 49, "#ffede9", .59)
  c.fillStyle = "white";
  c.beginPath();
  c.moveTo(50, 1)
  for (const [a, b] of [[99, 50], [50, 99], [1, 50], [50, 1]]) c.quadraticCurveTo(50, 50, a, b)
  c.fill()
})
const makeSprites = () => ({
  kick: coin("#ff9652", "#c64335", "#ffdd8d"), clap: block("#ff8165", "#ffe7a8", "#bd3549"),
  hats: coin("#ffcc47", "#e18718", "#fff9aa"), tamb: coin("#ffdd6a", "#e88633", "#fff8c5"),
  bass: block("#4ce3da", "#d8fff0", "#157fc5"), lead: coin("#f981cc", "#a033a0", "#ffd5f7"),
  arp: block("#85beff", "#ecfbff", "#7965dc"), keys: block("#ceb9ff", "#fff5f6", "#9157cd"),
  voice: block("#fff5d8", "#ffffff", "#ff9b63"), spark: spark(),
})

// Each lane is a stream of objects in camera space, with apparent size and
// position both determined by f / z. A tiny camera orbit adds parallax.
type Point = { x: number; y: number; r: number; a: number }
type Item = { at: number; id: Id; pitch: number; vel: number; len: number }
function objects(song: Song) {
  const result: Item[][] = song.steps.map((hits, i) => {
    const items: Item[] = []
    for (const h of hits) {
      if (!song.score.parts[h.id].on || !song.score.parts[h.id].gain || h.vel <= 0) continue
      if (h.id === "keys" && items.some(x => x.id === "keys")) continue
      items.push({ at: i, id: h.id, pitch: h.midi, vel: h.vel, len: h.len })
    }
    return items
  })
  return result
}
function level(song: Song, id: Id) {
  const p = song.score.parts[id]
  return p.on && p.gain > 0 ? Math.min(1, .36 + p.gain * .85) : 0
}
export function startProjection(canvas: HTMLCanvasElement, band: Transport, readMotion: () => boolean) {
  const c = canvas.getContext("2d", { alpha: false })!
  const sprites = makeSprites()
  let w = 0, h = 0, dpr = 1, frame = 0, disposed = false, stale = true
  let lastTime = 0, lastStep = -1, lastSong: Song | undefined, lastMotion = false, near = false
  let nodeMap: Item[][] = []
  let pointerX = 0, pointerY = 0, tiltX = 0, tiltY = 0
  let bg: Sprite | undefined, bgKey = ""
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)")
  const resize = () => {
    const r = canvas.getBoundingClientRect()
    w = Math.round(r.width);
    h = Math.round(r.height)
    dpr = Math.max(1, Math.min(devicePixelRatio || 1, 2, Math.sqrt(3300000 / Math.max(w * h, 1))))
    canvas.width = Math.max(1, Math.round(w * dpr));
    canvas.height = Math.max(1, Math.round(h * dpr))
    stale = true
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize()
  const mouse = (e: PointerEvent) => {
    if (e.pointerType !== "mouse") return
    const rect = canvas.getBoundingClientRect()
    pointerX = (e.clientX - rect.left) / rect.width - .5;
    pointerY = (e.clientY - rect.top) / rect.height - .5
    near = true
  }
  const reset = () => {
    pointerX = 0;
    pointerY = 0;
    near = false
  }
  canvas.addEventListener("pointermove", mouse);
  canvas.addEventListener("pointerleave", reset)
  function picture(song: Song, v: number, motion: boolean) {
    const s = song.score, theme = themes[s.scene], W = Math.min(w, 2.44 * h), H = Math.min(h, w * 1.21)
    const scale = Math.min(w / 2.08, h * .92)
    const cycle = v * T / 64
    const drift = Math.sin(cycle * .5)
    const cx = w * (.5 + tiltX * .085) + W * .040 * drift, cy = h * .46 + H * (.072 * tiltY + .03 * Math.cos(cycle + .6))
    const roll = .054 * Math.sin(cycle + 1.6) + tiltX * .19 + .052 * drift
    let kick = 0, accent = 0
    for (let j = 0; j < 4; j++) {
      const index = mod(Math.floor(v) - j, 64)
      const dt = v - Math.floor(v) + j - (index % 2 ? s.swing * .58 : 0)
      if (dt < 0) continue
      for (const item of nodeMap[index]) {
        const power = Math.exp(-dt * 1.68) * item.vel * level(song, item.id)
        if (item.id === "kick") kick = Math.max(kick, power)
        if (item.id === "keys" || item.id === "clap") accent = Math.max(accent, power)
      }
    }
    const pulse = motion && band.playing ? Math.max(kick, accent * .68) : .18
    const keyLevel = level(song, "keys"), bassLevel = level(song, "bass"), kickLevel = level(song, "kick")
    c.setTransform(dpr, 0, 0, dpr, 0, 0)
    c.globalAlpha = 1;
    c.globalCompositeOperation = "source-over"
    const desired = w + "x" + h + s.scene + ":" + dpr
    if (!bg || bgKey !== desired) {
      bgKey = desired
      bg = sheet(canvas.width, canvas.height, b => {
        b.scale(dpr, dpr)
        b.fillStyle = gradient(b.createLinearGradient(0, 0, 0, h), [[0, theme[0]], [.28, theme[1]], [.55, theme[2]], [.89, theme[1]], [1, theme[0]]]);
        b.fillRect(0, 0, w, h)
        b.save();
        b.translate(w * .5, h * .49);
        b.scale(w * .78, h * 1.08)
        b.fillStyle = gradient(b.createRadialGradient(0, 0, 0, 0, 0, 1), [[0, theme[4]], [.11, theme[3]], [.38, color(theme[2], .8)], [.74, color(theme[1], .48)], [1, color(theme[0], .12)]])
        b.fillRect(-1, -1, 2, 2);
        b.restore()
        glow(b, w * .76, h * .67, scale * .71, theme[4], .34)
        glow(b, w * .28, h * .18, scale * .84, "#7c6aff", .34)
        glow(b, w * .08, h * .78, scale * .58, theme[3], .46)
        // A fine, static emulsion prevents banding in the dark areas.
        const grain = sheet(128, 128, g => {
          const d = g.createImageData(128, 128)
          for (let i = 0; i < d.data.length; i += 4) {
            d.data[i] = d.data[i + 1] = d.data[i + 2] = rnd(i + 779) > .5 ? 255 : 0
            d.data[i + 3] = Math.floor(rnd(i + 13) * 12)
          }
          g.putImageData(d, 0, 0)
        })
        b.fillStyle = b.createPattern(grain, "repeat")!;
        b.fillRect(0, 0, w, h)
      })
    }
    c.drawImage(bg, 0, 0, w, h)
    if (s.scene === "Bloom") {
      // Empty mixes begin in violet; each instrumental entrance warms the room.
      const warmth = (keyLevel + .75 * bassLevel + kickLevel + level(song, "hats") + .6 * level(song, "arp")) / 4.35
      c.fillStyle = color("#231342", .61 * (1 - warmth))
      c.fillRect(0, 0, w, h)
      // This broader wash keeps the projected image luminous on a wall.
      c.fillStyle = color("#ff9dad", (.045 + .15 * clamp(2.4 - w / h, 0, 1)) * warmth)
      c.fillRect(0, 0, w, h)
    }
    const project = (z: number, r: number, a: number): Point => {
      const k = scale * (6.26 + .075 * pulse) / (z + 4.6), angle = a + roll + .039 * Math.sin(.18 * z + cycle)
      const dx = Math.sin(.087 * z + cycle) * Math.min(1, z * .08) * .128 * k
      return { x: cx + r * k * Math.cos(angle) + dx, y: cy + r * k * Math.sin(angle), r: k, a: angle }
    }
    function draw(im: Sprite, x: number, y: number, width: number, height: number, rot: number, alpha: number) {
      if (width < .25 || height < .18 || alpha < .005 || x < -width - height || x > w + width + height || y < -width - height || y > h + width + height) return
      c.save();
      c.translate(x, y);
      c.rotate(rot);
      c.globalAlpha = clamp(alpha, 0, 1);
      c.drawImage(im, -width / 2, -height / 2, width, height);
      c.restore()
    }
    c.globalCompositeOperation = "lighter"
    glow(c, cx, cy, scale * (.31 + .05 * pulse), theme[4], .17 + .07 * pulse)
    glow(c, cx, cy, scale * .067, theme[5], .36)
    // Dust and distant satellites, deterministic in both live and still frames.
    for (let i = 0; i < 322; i++) {
      const z = mod(rnd(i) * 74 - v * .34, 74) - 2.1
      const p = project(z, .94 + rnd(i + 546) * 3.22, rnd(i + 149) * T)
      if (p.x < 0 || p.x > w || p.y < 0 || p.y > h) continue
      const a = (.15 + .67 * rnd(i + 221)) * (.74 + .25 * Math.cos(cycle * 6 + i))
      const radius = clamp((.001 + .0038 * rnd(i + 654)) * p.r, .35, 2.3)
      c.fillStyle = color(theme[5], a);
      c.beginPath();
      c.arc(p.x, p.y, radius, 0, T);
      c.fill()
      if (i % 14 === 0) {
        const r = clamp(p.r * (.025 + .068 * rnd(i + 242)), 2, 44)
        c.strokeStyle = color(theme[5], a * .45);
        c.lineWidth = .86;
        c.beginPath();
        c.arc(p.x, p.y, r, 0, T);
        c.stroke()
      }
      if (i % 13 === 0) draw(sprites.spark, p.x, p.y, radius * 15, radius * 15, i * .1, a * .63)
    }
    // Faint radial traces. They have the same perspective as the events.
    for (let i = 0; i < 88; i++) {
      const a = T * rnd(i + 29), p = project(mod(49 * rnd(154 + i) - v * .65, 49), 1.5 + rnd(i) * 2.8, a)
      const dx = p.x - cx, dy = p.y - cy
      c.lineWidth = .4 + rnd(i + 43) * .6;
      c.strokeStyle = color(theme[5], .037 + rnd(i + 47) * .074)
      c.beginPath();
      c.moveTo(p.x, p.y);
      c.lineTo(p.x + dx * .39, p.y + dy * .39);
      c.stroke()
    }
    // Light gates on quarter notes. A second, intermittent arc belongs to the chord hits.
    for (let j = 17; j >= 0; j--) {
      const z = j * 4 - mod(v, 4) - .5
      const step = mod(Math.floor(v / 4) * 4 + j * 4, 64), p = project(z, 0, 0)
      const r = p.r * (.95 + .02 * pulse * kickLevel)
      if (r > Math.hypot(w, h) * 1.12) continue
      const main = step % 16 === 0, a = (.13 + .33 * keyLevel + .12 * Number(main)) * (.38 + .62 * clamp(1 - z / 75, 0, 1)) * clamp((z + 4.25) / 1.5, 0, 1)
      c.beginPath();
      c.arc(p.x, p.y, r, 0, T)
      c.strokeStyle = color(theme[5], a * .95);
      c.lineWidth = clamp(r * .0045, .6, 2.6);
      c.stroke()
      c.beginPath();
      c.arc(p.x, p.y, r, 0, T);
      c.strokeStyle = color(theme[5], a * .13);
      c.lineWidth = clamp(r * .024, 1.1, 11);
      c.stroke()
      const spin = step * .12 + cycle * .5
      if (keyLevel) {
        for (let k = 0; k < 3; k++) {
          const phi = spin + T * k / 3
          c.strokeStyle = color(theme[5], a * keyLevel * .94)
          c.lineWidth = clamp(r * (main ? .012 : .008), 1, 5)
          c.beginPath();
          c.arc(p.x, p.y, r, phi, phi + .18 + .11 * Math.sin(step));
          c.stroke()
          const dd = Math.min(40, r * .13)
          draw(sprites.spark, p.x + r * Math.cos(phi), p.y + r * Math.sin(phi), dd, dd, spin, a * keyLevel)
        }
      }
      if (main) {
        c.lineWidth = 1;
        c.strokeStyle = color(theme[5], .32 * a)
        c.beginPath();
        c.arc(p.x, p.y, r * 1.045, 0, T);
        c.stroke()
        for (let k = 0; k < 32; k++) {
          const theta = k * T / 32 + roll
          const L = k % 4 === 0 ? 1.031 : 1.016
          c.beginPath();
          c.moveTo(p.x + r * Math.cos(theta), p.y + r * Math.sin(theta));
          c.lineTo(p.x + L * r * Math.cos(theta), p.y + L * r * Math.sin(theta));
          c.stroke()
        }
      }
    }
    function strip(z1: number, z2: number, angle: number, radius: number, width: number, tint: string, alpha: number, arc = 0) {
      c.beginPath()
      for (const side of [-1, 1]) {
        for (let j = 0; j <= 20; j++) {
          const f = side === -1 ? j / 20 : 1 - j / 20, z = z1 + f * (z2 - z1)
          const a = angle + side * width / 2 + arc * Math.sin(z * .25 + cycle * 3)
          const p = project(z, radius, a)
          if (side === -1 && j === 0) c.moveTo(p.x, p.y); else c.lineTo(p.x, p.y)
        }
      }
      c.closePath();
      c.fillStyle = color(tint, alpha);
      c.fill()
    }
    if (bassLevel) {
      strip(-1.6, 80, 1.54, .86, .41, "#3ca3e9", .21 * bassLevel)
      for (const phi of [-.21, -.045, .21]) strip(-1.6, 84, 1.54 + phi, .86, .006, "#a5fffd", .53 * bassLevel)
    }
    if (keyLevel) {
      strip(-1, 80, 4.84, .80, .38, "#c7afff", .09 * keyLevel, .105)
      strip(-1, 80, 4.84, .80, .19, "#ffe8ff", .13 * keyLevel, .105)
      for (const da of [-.15, .15]) strip(-1, 80, 4.84 + da, .80, .006, "#fff8fe", .47 * keyLevel, .105)
    }
    if (s.take && level(song, "voice")) {
      const a = s.take.data
      for (let n = 0; n < 115; n++) {
        const vIndex = mod(v + n * .5 - s.take.offset, 64) / 64
        const index = Math.floor(vIndex * 64 * 15 / s.take.bpm * s.take.rate)
        if (index >= a.length) continue
        const p = project(n * .5, .83, .98 + Math.sin((v + n * .5) * .33) * .10)
        draw(sprites.voice, p.x, p.y, p.r * (.026 + Math.abs(a[index]) * .49), p.r * .032, p.a, .8)
      }
    }
    c.globalCompositeOperation = "source-over"
    const head = Math.floor(v), frac = v - head
    for (let j = 65; j >= -2; j--) {
      const group = nodeMap[mod(head + j, 64)]
      for (const item of group) {
        const { id, at, pitch, vel } = item
        if (id === "voice") continue
        const z = j - frac + (at % 2 ? s.swing * .58 : 0)
        const entry = clamp((z + 2.8) * .68, 0, 1)
        const a = entry * level(song, id) * (.56 + vel * .54) * clamp(1.3 - z / 86, .27, 1)
        if (!a) continue
        const shift = (rnd(at + 33) - .5) * .048
        let theta = 0, radius = 1, width = 0, height = 0, extra = 0
        switch (id) {
          case "kick": theta = PI - .124; radius = .99; width = .315; height = .172; extra = .09; break
          case "clap": theta = .024; radius = 1.05; width = .39; height = .22; extra = 1.08; break
          case "hats": theta = 3.64 + shift; radius = 1.04; width = .29; height = .086; extra = 1.00; break
          case "tamb": theta = 5.92 + shift; radius = 1.10; width = .193; height = .075; extra = .72; break
          case "bass": theta = 1.54 - (pitch - 41) * .012; radius = .89; width = .4; height = .205; extra = -.07; break
          case "keys": theta = 4.84 + .105 * Math.sin(z * .25 + cycle * 3); radius = .80; width = .34; height = .19; break
          case "arp": theta = .47 + shift + (pitch - 75) * .008; radius = .96; width = .122; height = .116; extra = .47; break
          case "lead": theta = 4.03 + clamp((pitch - 69) * .022, -.37, .38); radius = .88; width = .18; height = .18; break
        }
        const p = project(z, radius, theta)
        const wide = p.r * width * (.82 + .18 * vel), high = p.r * height * (.82 + .18 * vel)
        if (id === "keys" || id === "lead" || id === "bass") {
          c.globalCompositeOperation = "lighter"
          const end = project(z + item.len * .97, radius, theta)
          c.strokeStyle = color(COLORS[id], a * (id === "keys" ? .31 : .27));
          c.lineWidth = Math.max(.6, wide * .36);
          c.lineCap = "round"
          c.beginPath();
          c.moveTo(p.x, p.y);
          c.lineTo(end.x, end.y);
          c.stroke()
          c.globalCompositeOperation = "source-over"
        }
        const rot = p.a + PI / 2 + extra
        draw(sprites[id], p.x, p.y, wide, high, rot, a)
        if (id === "kick") {
          const q = project(z + .22, 1.24, PI - .286)
          draw(sprites.clap, q.x, q.y, wide * .89, high * .78, rot + .41, a * .87)
        }
        if (id === "clap" || id === "tamb") {
          const q = project(z + .39, radius * 1.02, theta - .12)
          draw(sprites[id], q.x, q.y, wide * .77, high * .68, rot + .16, a * .82)
        }
        if (id === "hats" && item.pitch === 46) draw(sprites.hats, p.x, p.y - high * .47, wide * .89, high * .61, rot, a * .84)
        if (z < 4 && z > -.9 && a > .62) {
          c.globalCompositeOperation = "lighter"
          draw(sprites.spark, p.x - high * .15, p.y - high * .29, .62 * wide, .62 * wide, rot * .2, .58 * a)
          c.globalCompositeOperation = "source-over"
        }
      }
    }
    c.lineCap = "butt"
    const shade = gradient(c.createLinearGradient(0, 0, 0, h), [[0, "#0c071a44"], [.28, "#0c071a00"], [.65, "#0c071a00"], [1, "#0b08186a"]])
    c.fillStyle = shade;
    c.fillRect(0, 0, w, h)
  }
  const tick = (time: number) => {
    if (disposed) return
    frame = requestAnimationFrame(tick)
    if (!w || !h || document.hidden) return
    const motion = readMotion() && !reduced.matches
    const { step, song } = band.clock()
    const moving = motion && (Math.abs(tiltX - pointerX) + Math.abs(tiltY - pointerY) > .001 || !near && Math.abs(tiltX) + Math.abs(tiltY) > .001)
    const x = motion ? step : 0
    if (!stale && lastSong === song && lastMotion === motion && lastStep === x && !moving) return
    if (!stale && time - lastTime < 15) return
    tiltX = motion ? tiltX * .92 + pointerX * .08 : 0;
    tiltY = motion ? tiltY * .92 + pointerY * .08 : 0
    if (song !== lastSong) nodeMap = objects(song)
    picture(song, x, motion)
    stale = false;
    lastTime = time;
    lastStep = x;
    lastSong = song;
    lastMotion = motion
  }
  frame = requestAnimationFrame(tick)
  return () => {
    disposed = true;
    ro.disconnect();
    cancelAnimationFrame(frame);
    canvas.removeEventListener("pointermove", mouse);
    canvas.removeEventListener("pointerleave", reset);
    bg = undefined
  }
}
