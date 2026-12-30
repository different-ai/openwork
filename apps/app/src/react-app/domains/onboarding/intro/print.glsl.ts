export const PRINT = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform float ratio;
uniform float focus;
uniform float night;
uniform float reveal;
uniform float time;
uniform vec2 origin;
uniform vec3 paper;
uniform sampler2D shot;
out vec4 color;

float grain(vec2 p) { return fract(52.982 * fract(dot(p, vec2(0.06711, 0.00584)))) - 0.5; }
float bayer2(vec2 p) { vec2 bit = mod(floor(p), 2.0); return 2.0 * abs(bit.x - bit.y) + bit.y; }

float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }

vec3 ramp(float lum) {
  vec3 deep = mix(vec3(0.012, 0.046, 0.17), vec3(0.03, 0.1, 0.34), night);
  vec3 blue = vec3(0.14, 0.39, 0.89);
  vec3 pale = mix(vec3(0.66, 0.83, 1.0), vec3(0.86, 0.94, 1.0), night);
  return lum < 0.45 ? mix(deep, blue, lum / 0.45) : mix(blue, pale, (lum - 0.45) / 0.55);
}

void main() {
  float pitch = max(2.0, round(ratio * 3.0));
  vec2 cell = floor(gl_FragCoord.xy / pitch);
  vec2 middle = (cell + 0.5) * pitch / resolution;
  float threshold = (16.0 * bayer2(cell) + 4.0 * bayer2(cell / 2.0) + bayer2(cell / 4.0) + 0.5) / 64.0;
  float jitter = grain(cell * vec2(13.1, 7.3));

  vec2 s = texture(shot, middle).rg;
  vec2 echo = texture(shot, middle + vec2(5.0 * pitch / resolution.x, 0.0)).rg;
  vec2 unit = pitch / resolution;
  float right = texture(shot, middle + vec2(unit.x, 0.0)).r;
  float left = texture(shot, middle - vec2(unit.x, 0.0)).r;
  float above = texture(shot, middle + vec2(0.0, unit.y)).r;
  float below = texture(shot, middle - vec2(0.0, unit.y)).r;
  float around = 0.25 * (right + left + above + below);
  float inner = night > 0.5 ? step(around, s.r + 0.02) : step(s.r, around + 0.02);
  float edge = inner * smoothstep(0.1, 0.42, length(vec2(right - left, above - below))) * smoothstep(0.3, 0.8, s.g) * focus;
  float lum = mix(s.r, smoothstep(0.02, 0.95 + 0.2 * night, s.r), 0.75);
  lum += night * (0.07 + 0.22 * max(echo.r - s.r, 0.0));
  lum = night > 0.5 ? max(lum, edge * 0.92) : mix(lum, 0.1, edge * 0.8);

  float body = focus * smoothstep(0.4, 0.9, s.g);
  float tone = night > 0.5 ? 0.06 + 1.05 * lum : 1.02 - 0.86 * lum * lum;
  float coverage = clamp(s.g * mix(tone, night > 0.5 ? 0.88 + 0.3 * lum : 1.06 - 0.42 * lum * lum, body), 0.0, 1.0);
  float lost = step(0.994, hash(cell + floor(time * 5.0) * 17.0));
  float printed = step(threshold, coverage * (1.0 + jitter * 0.16)) * (1.0 - lost);

  float levels = 5.0;
  float stepped = floor(clamp(lum, 0.0, 0.999) * levels + threshold) / levels;
  vec3 ink = ramp(clamp(stepped + jitter * 0.05, 0.0, 1.0));
  vec3 rgb = mix(paper, ink, printed);

  vec2 shape = vec2(resolution.x / resolution.y, 1.0);
  vec2 away = (middle - origin) * shape;
  float farthest = length(max(origin, 1.0 - origin) * shape);
  float gone = step(0.02 + threshold * 0.7 + length(away) * 0.6, reveal * (0.74 + farthest * 0.6));
  color = vec4(rgb, 1.0) * (1.0 - gone);
}`;
