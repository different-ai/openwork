export const VERTEX = `#version 300 es
void main() { gl_Position = vec4(vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0), 0.0, 1.0); }`;

const HEAD = `#version 300 es
precision highp float;
uniform vec2 resolution;
uniform vec2 pointer;
uniform int scene;
uniform float clock;
uniform float night;
uniform float opacity;
uniform vec4 touches[8];
uniform sampler2D atlas;
out vec4 result;

const float PI = 3.14159265;

mat2 turn(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
float box(vec3 p, vec3 b, float r) { vec3 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, max(q.y, q.z)), 0.0) - r; }
float card(vec3 p, vec2 b, float corner, float thick, float e) {
  vec2 q = abs(p.xy) - b + corner;
  vec2 w = vec2(length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - corner, abs(p.z) - thick) + e;
  return length(max(w, 0.0)) + min(max(w.x, w.y), 0.0) - e;
}
float puck(vec3 p, float r, float h, float e) { vec2 q = vec2(length(p.xz) - r, abs(p.y) - h) + e; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - e; }
float rod(vec3 p, vec3 a, vec3 b, float r) { vec3 q = p - a, l = b - a; return length(q - l * clamp(dot(q, l) / dot(l, l), 0.0, 1.0)) - r; }
float dot2(vec3 v) { return dot(v, v); }
float leaf(vec3 p, vec3 a, vec3 b, vec3 c) {
  vec3 ba = b - a, pa = p - a, cb = c - b, pb = p - b, ac = a - c, pc = p - c, n = cross(ba, ac);
  return sqrt((sign(dot(cross(ba, n), pa)) + sign(dot(cross(cb, n), pb)) + sign(dot(cross(ac, n), pc)) < 2.0)
    ? min(min(dot2(ba * clamp(dot(ba, pa) / dot2(ba), 0.0, 1.0) - pa), dot2(cb * clamp(dot(cb, pb) / dot2(cb), 0.0, 1.0) - pb)),
      dot2(ac * clamp(dot(ac, pc) / dot2(ac), 0.0, 1.0) - pc))
    : dot(n, pa) * dot(n, pa) / dot2(n));
}
float dunes(vec2 p) {
  float a = p.x * 0.16 + 1.1 * sin(p.y * 0.085) + 0.35 * sin(p.y * 0.21 + p.x * 0.05);
  float ridge = 1.0 - abs(sin(a));
  float b = p.x * 0.07 - p.y * 0.11 + 0.6 * sin(p.x * 0.06);
  return 2.5 * ridge * ridge + 1.7 * (1.0 - abs(sin(b))) - 2.0;
}
`;

const MAIN = `
void main() { result = vec4(shot(clock, gl_FragCoord.xy / resolution), 0.0, opacity); }
`;

export const asShot = (body: string) => HEAD + body + MAIN;
