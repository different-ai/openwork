import { asShot } from "./common.glsl";

export const PLACES = asShot(`int S;
float T;
int hit;
void near(inout float d, float e, int id) { if (e < d) { d = e; hit = id; } }

const float KEY = 0.19;
float desk(vec3 p) {
  float d = p.y; hit = 1;
  vec3 m = p - vec3(0.0, 1.28, -1.75);
  near(d, box(m, vec3(1.75, 0.99, 0.035), 0.03), 2);
  near(d, box(p - vec3(0.0, 0.25, -1.86), vec3(0.32, 0.3, 0.02), 0.015), 3);
  near(d, box(p - vec3(0.0, 0.015, -1.72), vec3(0.34, 0.016, 0.26), 0.01), 3);
  vec3 k = p - vec3(-0.1, 0.05, 0.3);
  k.yz *= turn(-0.045);
  float shell = box(k, vec3(1.42, 0.035, 0.5), 0.03);
  near(d, shell, 3);
  if (shell < 0.2) {
    vec2 id = clamp(round(k.xz / KEY), vec2(-7.0, -2.0), vec2(6.0, 2.0));
    vec3 q = k - vec3(id.x * KEY, 0.0, id.y * KEY);
    float press = smoothstep(0.86, 1.0, sin(T * 7.0 + hash(id) * 40.0)) * 0.022;
    near(d, box(q - vec3(0.0, 0.055 - press, 0.0), vec3(0.083, 0.024, 0.083), 0.018), 4);
  }
  vec3 c = p - vec3(1.9, 0.27, -0.55);
  float cup = max(abs(length(c.xz) - 0.215) - 0.016, abs(c.y) - 0.26);
  near(d, min(cup, puck(c + vec3(0.0, 0.24, 0.0), 0.215, 0.02, 0.01)), 5);
  vec3 h = c - vec3(0.24, 0.0, 0.0);
  near(d, length(vec2(length(h.xy * vec2(1.25, 1.0)) - 0.135, h.z)) - 0.024, 5);
  vec3 b = p - vec3(-2.15, 0.05, 0.05);
  b.xz *= turn(0.22);
  near(d, box(b, vec3(0.5, 0.045, 0.7), 0.015), 5);
  near(d, rod(b, vec3(0.18, 0.075, -0.45), vec3(0.3, 0.075, 0.4), 0.022), 3);
  return d;
}

vec3 flight(int index) {
  float z = -T * 7.0;
  if (index == 0) return vec3(0.35 * sin(T * 0.9), 4.1 + 0.18 * sin(T * 1.5), z);
  if (index == 1) return vec3(-3.4 + 0.3 * sin(T * 1.1), 4.7 + 0.2 * sin(T * 1.3 + 2.0), z - 5.2);
  return vec3(3.6 + 0.3 * sin(T * 0.8 + 1.0), 5.0 + 0.2 * sin(T * 1.2 + 4.0), z - 8.5);
}
float glider(vec3 p, int index) {
  vec3 q = p - flight(index);
  float far = length(q) - 1.7;
  if (far > 0.8) return far;
  q.xy *= turn(0.2 * cos(T * 0.9 + float(index) * 2.0));
  q.yz *= turn(-0.05);
  q.x = abs(q.x);
  vec3 nose = vec3(0.0, 0.0, -1.35);
  float wing = leaf(q, nose, vec3(0.92, 0.16, 0.95), vec3(0.1, 0.03, 0.88));
  float body = leaf(q, nose, vec3(0.1, 0.03, 0.88), vec3(0.0, -0.36, 0.84));
  return min(wing, body) - 0.008;
}
float sky(vec3 p) {
  float d = (p.y - dunes(p.xz)) * 0.55; hit = 10;
  for (int i = 0; i < 3; i++) near(d, glider(p, i), 11);
  return d;
}

float map(vec3 p) { return S == 1 ? desk(p) : sky(p); }

vec3 normalAt(vec3 p, float e) {
  vec2 k = vec2(1.0, -1.0) * e;
  return normalize(k.xyy * map(p + k.xyy) + k.yyx * map(p + k.yyx) + k.yxy * map(p + k.yxy) + k.xxx * map(p + k.xxx));
}
float shadow(vec3 p, vec3 l, float reach, float k) {
  float s = 1.0, t = 0.03;
  for (int i = 0; i < 22; i++) {
    float d = map(p + l * t);
    s = min(s, k * d / t);
    t += clamp(d, 0.03, reach * 0.12);
    if (s < 0.01 || t > reach) break;
  }
  return smoothstep(0.0, 1.0, s);
}
float occlusion(vec3 p, vec3 n) {
  float o = 0.0;
  for (int i = 1; i < 5; i++) { float h = 0.055 * float(i); o += (h - map(p + n * h)) / exp2(float(i)); }
  return clamp(1.0 - 3.2 * o, 0.0, 1.0);
}

vec2 fold(vec2 uv, float t) {
  float d = uv.x - 0.93 * uv.y + 0.055 * sin(4.5 * uv.y + 0.6 + t * 0.7) + 0.1;
  float ridge = fract(5.1 * d + 0.21 * sin(6.0 * uv.y + 2.0 * d) - 0.22 * t);
  float light = smoothstep(0.0, 0.15, ridge) * exp(-3.5 * ridge);
  float tone = mix(0.46, 0.06, smoothstep(0.12, 0.84, d));
  return vec2(mix(tone, 0.95, light * 0.8), smoothstep(-0.07, 0.36, d) * (0.96 - 0.39 * light));
}

vec2 shot(float t, vec2 uv) {
  S = scene;
  T = t;
  if (scene == 0) return fold(uv, t + 1.0);
  float aspect = resolution.x / resolution.y;
  if (scene == 5) {
    vec2 q = (uv - vec2(0.7, 0.44)) * vec2(aspect, 1.0);
    q.x *= 1.0 + 0.04 * sin(t);
    vec2 m = q / 0.62 * vec2(0.4, -0.4) * 0.97;
    float ink = abs(m.x) < 0.18 && abs(m.y) < 0.22 ? textureLod(atlas, vec2(0.25, 0.75) + m, 0.0).a : 0.0;
    vec2 f = fold(uv * 0.75 + vec2(0.28, 0.0), t + 3.0);
    return vec2(f.x, ink * 0.985);
  }

  vec3 ro, ta;
  float zoom = 1.6;
  vec2 shift = vec2(0.3, -0.24);
  float ease = 1.0 - exp(-t * 0.55);
  if (scene == 1) {
    ro = mix(vec3(-1.95, 0.42, 1.75), vec3(-2.7, 1.25, 2.7), ease);
    ta = mix(vec3(0.05, 0.62, -0.5), vec3(-0.05, 0.7, -0.8), ease);
    zoom = 1.42;
    shift = vec2(0.36, -0.3);
  } else {
    vec3 lead = flight(0);
    float a = 0.95 - t * 0.17;
    ro = lead + vec3(3.7 * sin(a), 0.75 + 0.22 * t, 3.7 * cos(a));
    ro.y = max(ro.y, dunes(ro.xz) + 0.5);
    ta = lead + vec3(0.0, -0.1, -2.0);
    zoom = 1.25;
    shift = vec2(0.3, -0.12);
  }
  ro += vec3(pointer.x * 0.22, pointer.y * 0.14, 0.0);
  vec2 q = (uv * 2.0 - 1.0) * vec2(aspect, 1.0) - shift * vec2(aspect, 1.0);
  vec3 f = normalize(ta - ro), r = normalize(cross(f, vec3(0.0, 1.0, 0.0))), u = cross(r, f);
  vec3 rd = normalize(q.x * r + q.y * u + zoom * f);

  float limit = scene == 4 ? 90.0 : 14.0;
  float dist = 0.02;
  bool found = false;
  for (int i = 0; i < 110; i++) {
    float d = map(ro + rd * dist);
    if (d < 0.0007 * dist + 0.0003) { found = true; break; }
    dist += d * 0.92;
    if (dist > limit) break;
  }

  float diagonal = uv.x - 0.93 * uv.y;
  float falloff = smoothstep(scene == 4 ? -0.46 : -0.62, scene == 4 ? 0.02 : -0.2, diagonal + 0.055 * sin(4.5 * uv.y + 0.6)) * smoothstep(-0.02, 0.3, uv.x + 0.1 * (1.0 - uv.y));
  vec3 sun = normalize(vec3(-0.12, 0.25, -0.85));
  if (!found) {
    if (scene != 4) return vec2(night > 0.5 ? 0.02 : 1.0, 0.0);
    float glow = pow(max(dot(rd, sun), 0.0), 24.0);
    float disc = smoothstep(0.9965, 0.9972, dot(rd, sun));
    float air = mix(0.5, 0.86, exp(-max(rd.y, 0.0) * 5.0)) - 0.28 * night;
    return vec2(clamp(air + glow * 0.3 + disc, 0.0, 1.0), falloff * 0.8);
  }
  vec3 p = ro + rd * dist;
  map(p);
  int id = hit;
  vec3 n = normalAt(p, 0.0006 + dist * 0.0004);
  float lum;
  float print = 1.0;

  if (scene == 4) {
    float lit = max(dot(n, sun), 0.0);
    if (id == 11) {
      lit = 0.42 + 0.58 * abs(dot(n, normalize(vec3(-0.35, 0.8, 0.25))));
      lum = pow(lit, 1.7) * 1.08;
    } else {
      float ripple = sin((p.x * 0.8 + p.z * 0.35 + 1.4 * sin(p.z * 0.35)) * 9.0) * exp(-dist * 0.09);
      lum = 0.07 + 0.95 * smoothstep(-0.02, 0.62, lit + ripple * 0.045) * mix(1.0, shadow(p + n * 0.05, sun, 14.0, 9.0), 0.85);
      lum += 0.1 * max(n.y, 0.0);
    }
    lum = mix(lum, mix(0.86, 0.5, night), 1.0 - exp(-dist * dist * 0.00055));
    return vec2(clamp(lum, 0.0, 1.0), falloff);
  }

  vec3 v = -rd;
  float ao = occlusion(p, n);
  float ground = mix(0.92, 0.2, night);
  vec3 lamp = normalize(vec3(-0.75, 0.85, 0.35));
  float key = max(dot(n, lamp), 0.0) * shadow(p + n * 0.004, lamp, 4.0, 7.0);
  vec3 toScreen = vec3(clamp(p.x, -1.5, 1.5), 1.2, -1.7) - p;
  float spill = max(dot(n, normalize(toScreen)), 0.0) / (0.6 + dot(toScreen, toScreen));
  float base = id == 1 ? ground : id == 4 ? mix(0.95, 0.5, night) : id == 5 ? 0.16 : 0.42;
  lum = base * (0.2 * ao + 0.72 * key * mix(1.0, 0.5, night) + spill * mix(0.3, 1.5, night));
  vec3 h = normalize(lamp + v);
  lum += (id == 1 ? 0.03 : 0.28) * pow(max(dot(n, h), 0.0), 46.0);
  if (id == 2 && n.z > 0.8) {
    vec2 g = (p.xy - vec2(0.0, 1.28)) / vec2(3.38, 1.86) + 0.5;
    bool inside = g.x > 0.0 && g.x < 1.0 && g.y > 0.0 && g.y < 1.0;
    float line = floor((1.0 - g.y) * 8.0);
    float within = fract((1.0 - g.y) * 8.0);
    float indent = 0.06 + 0.06 * floor(hash(vec2(line, 4.0)) * 3.0);
    float end = indent + 0.22 + 0.5 * hash(vec2(line, 8.0));
    float typed = min(end, indent + (T * 4.2 - line) * 0.55);
    float word = step(0.16, fract(g.x * 9.0 + hash(vec2(line, 2.0))));
    float glyph = step(indent, g.x) * step(g.x, typed) * word;
    float cursor = step(typed, g.x) * step(g.x, typed + 0.035) * step(line, T * 4.2) * step(T * 4.2, line + 1.6);
    float written = step(0.5, line) * step(line, 6.5) * step(0.3, within) * step(within, 0.68) * max(glyph, cursor);
    float rim = step(0.485, max(abs(g.x - 0.5), abs(g.y - 0.5)));
    lum = inside ? max(mix(0.13, 0.98, written), rim * 0.7) : 0.03;
  }
  if (id == 1) print = smoothstep(7.5, 1.6, length(p.xz - vec2(0.0, -0.3)));
  return vec2(clamp(lum, 0.0, 1.0), falloff * print);
}
`);
