import { asShot } from "./common.glsl";

export const KEYS = asShot(`const float keysAmp = 7.5;
const float keysFreq = 0.105;
const float keysPhase = -1.15;
const float keysBend = 0.0011;
const float keysSea = -1.9;
vec4 keysId[3];
vec4 keysSink[3];
vec4 keysBeam[12];
vec4 keysEdge[12];
float keysGlow[12];
float keysFar = 0.0;
float keysEye;
vec3 keysAhead;
bool keysSoft = false;
int keysHit;
vec3 keysCell;

vec2 keysCurve(float u) { float a = keysFreq * u + keysPhase; return vec2(keysAmp * sin(a), keysAmp * keysFreq * cos(a)); }
float keysLength(float u) {
  float q = keysAmp * keysAmp * keysFreq * keysFreq * 0.25;
  return u + q * (u + sin(2.0 * (keysFreq * u + keysPhase)) / (2.0 * keysFreq));
}
vec2 keysLocal(vec2 p) {
  float u = p.y;
  vec2 c = keysCurve(u);
  u += c.y * (p.x - c.x) / (1.0 + c.y * c.y);
  c = keysCurve(u);
  u += (p.y - u + c.y * (p.x - c.x)) / (1.0 + c.y * c.y);
  c = keysCurve(u);
  return vec2(keysLength(u), (p.x - c.x - c.y * (p.y - u)) / sqrt(1.0 + c.y * c.y));
}
vec2 keysWorld(float s, float w) {
  float u = s * 0.9;
  for (int i = 0; i < 3; i++) { float b = keysCurve(u).y; u += (s - keysLength(u)) / (1.0 + 0.5 * b * b); }
  vec2 c = keysCurve(u);
  return vec2(c.x, u) + vec2(1.0, -c.y) * w / sqrt(1.0 + c.y * c.y);
}
float keysRise(float i) { return 0.9 * sin(i * 0.13 + 0.4); }
bool keysSharp(float i) { float m = mod(i, 7.0); return m != 2.0 && m != 6.0; }
float keysShift(float i) { float m = mod(i, 7.0); return m == 0.0 || m == 3.0 ? -0.1 : m == 1.0 || m == 5.0 ? 0.1 : 0.0; }
float keysPressed(float id) {
  vec4 v = vec4(id);
  return dot(vec4(equal(keysId[0], v)), keysSink[0]) + dot(vec4(equal(keysId[1], v)), keysSink[1])
    + dot(vec4(equal(keysId[2], v)), keysSink[2]);
}
float keysDrop(float u) { float d = u - keysEye; return keysBend * d * d; }

float keysMap(vec3 p) {
  p.y += keysDrop(p.z);
  float sea = p.y - keysSea;
  keysHit = 0;
  if (p.y > 2.3) return p.y - 1.7;
  vec2 l = keysLocal(p.xz);
  float side = abs(l.y) - 3.2;
  if (side > 1.0) return min(sea, side * 0.9);
  float i = floor(l.x), x = l.x - i - 0.5;
  float sink = min(keysPressed(i * 2.0), 1.0);
  float top = keysRise(i) - 0.42 * sink;
  float d = box(vec3(x, p.y - top + 1.6, l.y), vec3(mix(0.48, 0.505, keysFar), 1.6, 3.2), mix(0.075, 0.01, keysFar));
  keysHit = 1;
  keysCell = vec3(i * 2.0, x, l.y);
  float b = floor(l.x - 0.5);
  if (keysSharp(b)) {
    float bx = l.x - b - 1.0 - keysShift(b);
    float push = min(keysPressed(b * 2.0 + 1.0), 1.0);
    float bt = 0.5 * (keysRise(b) + keysRise(b + 1.0)) + 0.54 - 0.34 * push;
    float by = p.y - bt;
    float taper = 0.29 - 0.05 * smoothstep(-0.5, 0.0, by);
    float e = box(vec3(bx, by + 0.6, l.y + 1.2 + 0.12 * by), vec3(taper, 0.6, 2.0), 0.085) * 0.95;
    if (e < d) { d = e; keysHit = 2; keysCell = vec3(b * 2.0 + 1.0, bx, l.y); }
  }
  if (!keysSoft && p.y < 1.6 && side < 0.0) d = min(d, 0.54 + 0.002 * max(p.z - keysEye, 0.0) - abs(x));
  if (sea < d) { d = sea; keysHit = 0; }
  return d * 0.92;
}
vec3 keysNormal(vec3 p, float e) {
  vec2 k = vec2(1.0, -1.0) * e;
  return normalize(k.xyy * keysMap(p + k.xyy) + k.yyx * keysMap(p + k.yyx) + k.yxy * keysMap(p + k.yxy) + k.xxx * keysMap(p + k.xxx));
}
float keysShade(vec3 p, vec3 l) {
  float s = 1.0, t = 0.05;
  keysSoft = true;
  for (int i = 0; i < 20; i++) {
    float d = keysMap(p + l * t);
    s = min(s, 12.0 * d / t);
    t += clamp(d, 0.07, 0.6);
    if (s < 0.01 || t > 6.0) break;
  }
  keysSoft = false;
  return smoothstep(0.0, 1.0, s);
}
void keysCamera(float t, out vec3 ro, out mat3 m) {
  ro = vec3(-0.6 + 0.35 * t, 5.0 + 0.15 * t, 2.7 * t - 1.0);
  vec3 f = normalize(vec3(0.02 - 0.02 * t, 0.0, 1.0));
  vec3 r = normalize(vec3(f.z, 0.0, -f.x));
  m = mat3(r, cross(f, r), f);
}
vec3 keysRay(mat3 m, vec2 uv) {
  float aspect = resolution.x / resolution.y;
  vec2 q = (uv * 2.0 - 1.0 - vec2(0.24 - 0.5 * max(1.1 - aspect, 0.0), 0.32)) * vec2(aspect, 1.0);
  return normalize(m * vec3(q, 1.3));
}
float keysTouched(vec4 h, float t) {
  vec3 o; mat3 m;
  keysCamera(t - h.z, o, m);
  vec3 d = keysRay(m, h.xy);
  float far = o.y / max(-d.y, 0.05);
  for (int i = 0; i < 3; i++) {
    vec3 p = o + d * far;
    float e = p.z - o.z;
    float floorY = keysRise(floor(keysLocal(p.xz).x)) - keysBend * e * e;
    far = min((o.y - floorY) / max(-d.y, 0.05), 45.0);
  }
  vec3 p = o + d * far;
  vec2 l = keysLocal(p.xz);
  if (abs(l.y) > 4.0) return -999.0;
  float b = floor(l.x - 0.5);
  if (l.y < 0.8 && keysSharp(b) && abs(l.x - b - 1.0 - keysShift(b)) < 0.29) return b * 2.0 + 1.0;
  return floor(l.x) * 2.0;
}
void keysPlay(int slot, float id, float age, float power, float life) {
  float sink = smoothstep(0.0, 0.14, age) * (1.0 - smoothstep(0.65, 1.3, age)) * power;
  keysId[slot / 4][slot % 4] = id;
  keysSink[slot / 4][slot % 4] = sink;
  float i = floor(id * 0.5);
  bool sharp = mod(id, 2.0) > 0.5;
  float s = sharp ? i + 1.0 + keysShift(i) : i + 0.5;
  vec2 a = keysWorld(s, -3.2), b = keysWorld(s, 3.2);
  vec2 c = mix(a, b, sharp ? 0.44 : 0.8);
  keysEdge[slot] = vec4(a, b);
  keysGlow[slot] = sink;
  keysBeam[slot] = vec4(c.x, age, c.y, power * smoothstep(0.0, 0.22, age) * (1.0 - smoothstep(life * 0.4, life, age)));
}
float keysLight(vec3 ro, vec3 rd, float dist) {
  float sum = 0.0, flat2 = dot(rd.xz, rd.xz);
  for (int i = 0; i < 12; i++) {
    vec4 b = keysBeam[i];
    if (b.w < 0.01) continue;
    vec2 q = b.xz - ro.xz;
    float along = dot(q, rd.xz) / flat2;
    if (along < 0.0) continue;
    float off = abs(q.x * rd.z - q.y * rd.x) / sqrt(flat2);
    float y = ro.y + rd.y * along + keysDrop(b.z);
    float tall = 8.2 * (1.0 - exp(-b.y * 4.0));
    float fade = 1.0 - smoothstep(0.0, tall, y);
    fade *= smoothstep(-0.6, 0.3, y) * smoothstep(-0.7, 0.2, dist - along) * smoothstep(1.5, 7.0, along);
    sum += b.w * fade * (0.95 * exp(-off * off * 170.0) + 0.24 * exp(-off * off * 12.0));
  }
  return min(sum, 1.0);
}
float keysSpill(vec3 p, vec3 rd) {
  float sum = 0.0;
  vec2 v = normalize(rd.xz);
  float wave = 0.72 + 0.28 * sin(p.z * 5.0 + 1.7 * sin(p.x * 1.6 + p.z * 0.3) + p.x);
  for (int i = 0; i < 12; i++) {
    if (keysGlow[i] < 0.01) continue;
    vec2 a = p.xz - keysEdge[i].xy, b = p.xz - keysEdge[i].zw;
    float side = abs(b.x * v.y - b.y * v.x), back = -dot(b, v);
    float streak = exp(-side * side * 1.6) * exp(-max(back, 0.0) * 0.22) * smoothstep(-1.2, 0.2, back);
    sum += keysGlow[i] * (0.75 * streak + 0.6 * exp(-dot(a, a) * 0.16) + 0.4 * exp(-dot(b, b) * 0.16));
  }
  return sum * wave;
}
float keysSky(vec3 rd, vec3 sun) {
  float s = max(dot(rd, sun), 0.0);
  vec3 e = rd / max(dot(rd, keysAhead), 0.01) - sun / dot(sun, keysAhead);
  float air = mix(0.36, mix(0.66, 0.8, night), exp(-max(rd.y, 0.0) * 5.5)) - 0.3 * night;
  return air + 0.24 * pow(s, 30.0) + 1.0 - smoothstep(0.094, 0.098, length(e));
}

vec2 shot(float t, vec2 uv) {
  for (int i = 0; i < 4; i++) {
    float n = floor((t + 0.35) / 0.4) - float(i);
    float born = n * 0.4 - 0.35, quiet = 1.0;
    for (int j = 0; j < 8; j++) {
      float gap = born - (t - touches[j].z);
      if (touches[j].z < 90.0 && gap > 0.0 && gap < 0.9) quiet = 0.0;
    }
    float k = mod(n, 4.0);
    float id = 14.0 + 14.0 * floor(n / 4.0) + (k < 0.5 ? 0.0 : k < 1.5 ? 4.0 : k < 2.5 ? 7.0 : 12.0);
    keysPlay(i, id, max(t - born, 0.0), n < 0.0 ? 0.0 : quiet, 1.2);
  }
  for (int i = 0; i < 8; i++) {
    vec4 h = touches[i];
    float id = h.z < 1.4 ? keysTouched(h, t) : -999.0;
    if (id > -900.0) keysPlay(i + 4, id, h.z, clamp(h.w, 0.0, 1.0), 1.4);
    else {
      keysId[(i + 4) / 4][i % 4] = -999.0;
      keysSink[(i + 4) / 4][i % 4] = 0.0;
      keysBeam[i + 4] = vec4(0.0);
      keysGlow[i + 4] = 0.0;
    }
  }
  vec3 ro; mat3 m;
  keysCamera(t, ro, m);
  keysEye = ro.z;
  keysAhead = m[2];
  ro += m[0] * pointer.x * 0.25 + vec3(0.0, pointer.y * 0.15, 0.0);
  vec3 rd = keysRay(m, uv);
  vec3 sun = normalize(vec3(0.33, 0.24, 1.0));

  float dist = 0.05;
  for (int i = 0; i < 100; i++) {
    keysFar = smoothstep(7.0, 15.0, dist);
    float d = keysMap(ro + rd * dist);
    if (d < 0.0008 * dist + 0.0004) break;
    dist += d;
    if (dist > 95.0) break;
  }
  bool found = dist <= 95.0;
  float room = 1.0 - smoothstep(0.57, 0.72, uv.y);
  float diagonal = uv.x - 0.93 * uv.y;
  float falloff = smoothstep(-0.46, 0.02, diagonal + 0.055 * sin(4.5 * uv.y + 0.6)) * smoothstep(-0.02, 0.3, uv.x + 0.1 * (1.0 - uv.y));
  falloff *= smoothstep(0.0, 0.17, length(max(vec2(uv.x - 0.55, 0.72 - uv.y), 0.0)));
  float beam = mix(0.84, 0.96, night);
  if (!found) {
    float glow = keysLight(ro, rd, 200.0) * room, air = clamp(keysSky(rd, sun), 0.0, 1.0);
    return vec2(mix(air, max(air, beam), glow), falloff * mix(0.85, 1.0, glow));
  }
  vec3 p = ro + rd * dist;
  keysFar = smoothstep(7.0, 15.0, dist);
  keysMap(p);
  int id = keysHit;
  vec3 cell = keysCell;
  vec3 n = keysNormal(p, 0.0008 + dist * 0.0005);
  if (id == 1 && p.y + keysDrop(p.z) > keysRise(cell.x * 0.5) - 0.42 * keysPressed(cell.x) - 0.3 && cell.z < 3.1) n = normalize(mix(n, vec3(0.0, 1.0, 0.0), keysFar));
  float lum;
  if (id == 0) {
    n = normalize(vec3(0.03 * sin(p.x * 1.3 + p.z * 2.1 + t), 1.0, 0.03 * sin(p.z * 3.1 - p.x * 0.7 + t * 1.3)));
    vec3 r = reflect(rd, n);
    r.y = abs(r.y);
    lum = keysSky(r, sun) * 0.62 + 0.35 * keysLight(p, r, 200.0) + 0.42 * (1.0 - exp(-0.9 * keysSpill(p, rd)));
  } else {
    float sunlit = max(dot(n, sun), 0.0);
    float shade = sunlit > 0.0 ? keysShade(p + n * (0.03 + 0.2 * keysFar * float(id == 1)), sun) : 0.0;
    float up = max(n.y, 0.0);
    vec3 r = reflect(rd, n);
    float sheen = pow(1.0 - max(dot(-rd, n), 0.0), 4.0);
    float pool = 0.0;
    for (int i = 0; i < 12; i++) {
      vec2 q = p.xz - keysBeam[i].xz;
      pool += keysGlow[i] * exp(-dot(q, q) * 0.5);
    }
    if (id == 1) lum = 0.13 + mix(0.3, 0.16, night) * up + mix(0.42, 0.36, night) * smoothstep(0.0, 0.24, sunlit) * shade + 0.12 * sheen;
    else {
      vec3 g = normalize(vec3(r.x, abs(r.y) + 0.02, r.z));
      float mirror = 0.12 + 0.8 * pow(1.0 - max(dot(-rd, n), 0.0), 3.0);
      lum = 0.015 + 0.05 * smoothstep(0.0, 0.5, sunlit) * shade + mirror * mix(0.2, 1.0, exp(-g.y * 3.0));
      lum += 0.2 * smoothstep(0.2, 0.6, n.y) * (1.0 - smoothstep(0.8, 0.98, n.y)) * (1.0 - keysFar);
      lum += 0.4 * pow(max(dot(r, sun), 0.0), 40.0) * mix(0.5, 1.0, shade) + 0.3 * keysLight(p + n * 0.05, g, 200.0);
    }
    keysSoft = true;
    float touch = clamp(0.5 + 0.5 * keysMap(p + n * 0.16) / 0.147, 0.0, 1.0) * clamp(0.45 + 0.55 * keysMap(p + n * 0.5) / 0.46, 0.0, 1.0);
    keysSoft = false;
    lum *= mix(1.0, touch, 1.0 - keysFar);
    if (id == 1) {
      float foot = dist * dist / (ro.y * 0.65 * resolution.y);
      float thin = max(0.035, foot);
      lum *= 1.0 - 0.7 * (0.035 / thin) * smoothstep(0.5 - thin * 1.6, 0.5 - thin * 0.4, abs(cell.y)) * (1.0 - smoothstep(0.1, 0.26, foot));
    }
    lum += (id == 1 ? 0.2 : 0.12) * pool;
    lum += keysPressed(cell.x) * mix(0.22, id == 2 ? 0.6 : 0.42, up);
  }
  lum = mix(lum, mix(0.68, 0.5, night), 1.0 - exp(-dist * dist * 0.0007));
  lum = mix(lum, max(lum, beam), keysLight(ro, rd, dist) * room);
  return vec2(clamp(lum, 0.0, 1.0), falloff);
}
`);
