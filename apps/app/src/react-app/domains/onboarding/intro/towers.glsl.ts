import { asShot } from "./common.glsl";

export const TOWERS = asShot(`const vec3 towersA = vec3(4.3, 9.6, -13.0);
const vec3 towersB = vec3(-17.5, 10.2, -43.0);
int towersHit;
vec3 towersP;
mat3 towersM;

float towersOne(vec3 p, float r) {
  float shaft = max(r - mix(0.33, 0.66, clamp(-p.y * 0.085, 0.0, 1.0)), p.y + 0.5);
  float ring = puck(p + vec3(0.0, 0.52, 0.0), 0.6 , 0.07, 0.02);
  float lamp = puck(p, 0.23, 0.46, 0.03);
  float roof = max((r - 0.46 + (p.y - 0.42) * 0.62) * 0.85, 0.42 - p.y);
  float tip = rod(p, vec3(0.0, 1.0, 0.0), vec3(0.0, 1.75, 0.0), 0.022);
  float body = min(min(shaft * 0.97, ring), min(roof, tip));
  towersHit = lamp < body ? 3 : 2;
  return min(body, lamp);
}
float towersTall(vec3 p) {
  vec3 a = p - towersA, b = p - towersB;
  float ra = length(a.xz), rb = length(b.xz);
  if (rb < ra) { a = b; ra = rb; }
  float far = max(ra - 0.9, a.y - 1.9);
  towersHit = 2;
  return far > 0.5 ? far : towersOne(a, ra);
}
float towersPlane(vec3 p) {
  vec3 q = p - towersP;
  float far = length(q) - 1.75;
  if (far > 0.6) return far;
  q = q * towersM;
  q.x = abs(q.x);
  vec3 nose = vec3(0.0, 0.0, -1.35);
  return (min(leaf(q, nose, vec3(0.92, 0.16, 0.95), vec3(0.1, 0.03, 0.88)), leaf(q, nose, vec3(0.1, 0.03, 0.88), vec3(0.0, -0.36, 0.84))) - 0.01);
}
float towersMap(vec3 p) {
  float d = towersTall(p);
  int id = towersHit;
  float g = (p.y - dunes(p.xz)) * 0.6;
  if (g < d) { d = g; id = 1; }
  float w = towersPlane(p);
  if (w < d) { d = w; id = 4; }
  towersHit = id;
  return d;
}
vec3 towersNormal(vec3 p, float e) {
  vec2 k = vec2(1.0, -1.0) * e;
  return normalize(k.xyy * towersMap(p + k.xyy) + k.yyx * towersMap(p + k.yyx) + k.yxy * towersMap(p + k.yxy) + k.xxx * towersMap(p + k.xxx));
}
float towersShade(vec3 p, vec3 l) {
  float s = 1.0, d = 0.08;
  for (int i = 0; i < 20; i++) {
    vec3 q = p + l * d;
    float h = min(towersTall(q), (q.y - dunes(q.xz)) * 0.6);
    s = min(s, 11.0 * h / d);
    d += clamp(h, 0.12, 2.6);
    if (s < 0.01 || d > 32.0) break;
  }
  return smoothstep(0.0, 1.0, s);
}
float towersPulse(float x) { return x < 0.0 ? 0.0 : smoothstep(0.0, 0.07, x) * exp(-max(x - 0.07, 0.0) * 4.2); }
vec3 towersPath(float u) {
  vec3 a = towersA + vec3(-0.6, -0.4, 0.8), b = vec3(0.3, 0.6, -1.2), c = vec3(-2.8, 2.3, -6.0), d = towersB + vec3(0.8, -0.2, 1.0);
  float v = 1.0 - u;
  return v * v * v * a + 3.0 * v * v * u * b + 3.0 * v * u * u * c + u * u * u * d;
}
float towersBeam(vec3 ro, vec3 rd, float dist, vec3 o, vec3 b, float reach, float open) {
  vec3 w = ro - o;
  float k = dot(rd, b), m = dot(rd, w), n = dot(b, w), q = max(1.0 - k * k, 0.002);
  float along = max((n - k * m) / q, 0.0);
  float s = clamp(dot(o + b * along - ro, rd), 0.0, dist);
  float at = max(dot(ro + rd * s - o, b), 0.0);
  float off = length(ro + rd * s - o - b * at);
  float wide = 0.14 + open * at;
  return exp(-off * off / (wide * wide)) * exp(-at / reach) * min(1.0 / sqrt(q), 2.5) * smoothstep(0.0, 0.5, at);
}
float towersGlow(vec3 ro, vec3 rd, float dist, vec3 o, float size) {
  vec3 w = o - ro;
  float s = dot(w, rd);
  float off = length(w - rd * s) / size;
  return s - 0.7 > dist ? 0.0 : 1.0 / (1.0 + off * off * 9.0) * exp(-off * 0.5);
}

vec2 shot(float t, vec2 uv) {
  float aspect = resolution.x / resolution.y;
  float call = towersPulse(t - 0.6) + towersPulse(t - 1.05) + towersPulse(t - 2.3);
  float reply = towersPulse(t - 1.65) + towersPulse(t - 1.95) + towersPulse(t - 2.58);
  float beam = smoothstep(0.4, 0.65, t) * (1.0 - 0.85 * smoothstep(1.45, 1.75, t)) + 0.8 * smoothstep(2.2, 2.35, t) * (1.0 - smoothstep(2.45, 2.65, t));
  float back = smoothstep(1.58, 1.75, t) * (1.0 - 0.8 * smoothstep(2.1, 2.35, t)) + 0.8 * smoothstep(2.52, 2.68, t);
  for (int i = 0; i < 8; i++) {
    beam += 0.5 * touches[i].w * towersPulse(touches[i].z);
    back += 0.5 * touches[i].w * towersPulse(touches[i].z - 0.5);
    call += touches[i].w * towersPulse(touches[i].z);
    reply += touches[i].w * towersPulse(touches[i].z - 0.5);
  }
  call = min(call, 1.2);
  reply = min(reply, 1.2);
  beam = min(beam, 1.0) * (0.7 + 0.3 * min(call, 1.0));
  back = min(back, 1.0) * (0.7 + 0.3 * min(reply, 1.0));

  float u = clamp((t - 0.72) * 0.265, 0.0, 1.0);
  towersP = towersPath(u);
  vec3 ahead = normalize(towersPath(u + 0.01) - towersP);
  vec3 side = normalize(cross(ahead, vec3(0.28 * cos(t * 1.7) - 0.3, 1.0, 0.0)));
  towersM = mat3(side, cross(side, ahead), -ahead);

  float sweep = smoothstep(0.35, 1.35, t);
  vec3 toB = normalize(towersB - towersA);
  vec3 aim = toB;
  aim.xz *= turn(-2.3 * (1.0 - sweep) + 0.16 * pointer.x);
  aim.y += -1.5 * (1.0 - sweep) * sqrt(max(1.0 - sweep, 0.0)) + 0.06 * pointer.y;
  aim = normalize(aim);
  vec3 home = -toB;
  home.xz *= turn(-0.07 - 0.3 * (1.0 - smoothstep(1.55, 2.0, t)));

  float ease = 1.0 - exp(-t * 0.5);
  vec3 ro = mix(vec3(-0.9, 2.9, 1.4), vec3(0.5, 3.9, -0.6), ease) + vec3(pointer.x * 0.35, pointer.y * 0.2, 0.0);
  ro.y = max(ro.y, dunes(ro.xz) + 0.9);
  vec3 ta = ro + vec3(0.02 - 0.06 * ease, 0.0, -1.0);
  vec2 q = (uv * 2.0 - 1.0 - vec2(0.3, -0.16)) * vec2(aspect, 1.0);
  vec3 f = normalize(ta - ro), r = normalize(cross(f, vec3(0.0, 1.0, 0.0))), up = cross(r, f);
  vec3 rd = normalize(q.x * r + q.y * up + 1.25 * clamp(aspect / 1.25, 0.7, 1.0) * f);

  float dist = 0.05, limit = 110.0;
  bool found = true;
  for (int i = 0; i < 100; i++) {
    vec3 p = ro + rd * dist;
    if (rd.y > 0.0 && p.y > 12.5) { found = false; break; }
    float d = towersMap(p);
    if (d < 0.0007 * dist + 0.0004) break;
    dist += d * 0.94;
    if (dist > limit) { found = false; break; }
  }

  float diagonal = uv.x - 0.93 * uv.y;
  float falloff = smoothstep(-0.25, 0.05, diagonal - 0.12 * max(1.25 - aspect, 0.0) + 0.055 * sin(4.5 * uv.y + 0.6)) * smoothstep(0.06, 0.4, uv.x + 0.1 * (1.0 - uv.y));
  vec3 sun = normalize(vec3(-0.72, 0.3, -0.42));
  falloff *= 1.0 - smoothstep(0.7, 0.8, uv.y) * smoothstep(1.25, 1.0, aspect);
  float low = exp(-max(rd.y, 0.0) * 6.0);
  float east = 0.5 + 0.5 * dot(normalize(rd.xz), normalize(vec2(-0.45, -0.9)));
  float air = mix(mix(0.4, 0.74, low * east), mix(0.09, 0.4, low * east), night);
  float lum = air;
  float print = mix(0.9, 0.94, night);
  if (found) {
    vec3 p = ro + rd * dist;
    towersMap(p);
    int id = towersHit;
    vec3 n = towersNormal(p, 0.0008 + dist * 0.0004);
    float shade = towersShade(p + n * 0.05, sun);
    float lit = max(dot(n, sun), 0.0) * shade;
    vec3 la = towersA - p, lb = towersB - p;
    float da = length(la), db = length(lb);
    la /= da; lb /= db;
    print = 1.0;
    if (id == 1) {
      float ripple = sin((p.x * 0.8 + p.z * 0.35 + 1.4 * sin(p.z * 0.35)) * 9.0) * exp(-dist * 0.15);
      lum = mix(0.08, 0.05, night) + mix(0.6, 0.24, night) * smoothstep(0.0, 0.8, lit + ripple * 0.085 * shade) + 0.05 * n.y;
      float graze = smoothstep(-0.05, 0.5, dot(n, la) + ripple * 0.06);
      float spot = exp(-(1.0 - dot(-la, aim)) * 60.0);
      lum += graze * (spot * beam * mix(0.3, 0.38, night) + call * 0.3 / (1.0 + da * da * 0.006));
      lum += smoothstep(-0.05, 0.5, dot(n, lb)) * reply * 0.6 / (1.0 + db * db * 0.008);
    } else if (id == 4) {
      lum = mix(0.86, 0.74, night) + 0.26 * abs(dot(n, normalize(vec3(-0.35, 0.8, 0.25))));
    } else if (id == 3) {
      lum = 0.8 + (p.z > -28.0 ? call : reply);
    } else {
      float rim = pow(1.0 - max(dot(n, -rd), 0.0), 3.0);
      lum = 0.05 + mix(0.62, 0.42, night) * lit + 0.1 * rim;
      float h = (p.z > -28.0 ? towersA.y : towersB.y) - p.y;
      lum += (p.z > -28.0 ? call : reply) * 0.5 * exp(-h * 0.5);
    }
    float haze = 1.0 - exp(-dist * dist * 0.0003);
    if (id != 3) lum = mix(lum, air, id == 1 ? haze : haze * 0.7);
  } else if (night > 0.5) {
    vec2 g = rd.xy / -rd.z * 34.0, cell = floor(g);
    float star = step(0.955, hash(cell)) * smoothstep(0.2, 0.08, length(fract(g) - 0.5));
    lum += star * 0.8 * smoothstep(0.05, 0.3, rd.y);
  }
  float seen = found ? dist : 200.0;
  lum += 0.46 * beam * towersBeam(ro, rd, seen, towersA, aim, 24.0, 0.05);
  lum += 0.6 * back * towersBeam(ro, rd, seen, towersB, home, 42.0, 0.036);
  lum += (0.22 + 0.75 * call) * towersGlow(ro, rd, seen, towersA, 1.25);
  lum += (0.25 + 0.95 * reply) * towersGlow(ro, rd, seen, towersB, 3.2);
  return vec2(clamp(lum, 0.0, 1.0), falloff * print);
}
`);
