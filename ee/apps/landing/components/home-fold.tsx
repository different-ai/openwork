"use client";

import { useEffect, useRef } from "react";

import styles from "./landing-home.module.css";

const fold = `#version 300 es
precision highp float;
uniform mediump vec2 u_resolution;
uniform mediump float u_pixelRatio;
uniform float u_progress;
out vec4 fragColor;

float grain(vec2 p) {
  return fract(52.982 * fract(dot(p, vec2(0.06711, 0.00584)))) - 0.5;
}

float bayer2(vec2 p) {
  vec2 bit = mod(floor(p), 2.0);
  return 2.0 * abs(bit.x - bit.y) + bit.y;
}

void main() {
  float pitch = round(u_pixelRatio * (u_resolution.x / u_pixelRatio < 420.0 ? 3.5 : 5.5));
  vec2 cell = floor(gl_FragCoord.xy / pitch);
  float flow = smoothstep(0.0, 1.0, u_progress);
  vec2 uv = mix((cell + 0.5) * pitch, gl_FragCoord.xy, flow) / u_resolution;
  float jitter = grain(cell * vec2(13.1, 7.3)) * (1.0 - flow);
  float threshold = (16.0 * bayer2(cell) + 4.0 * bayer2(cell / 2.0) + bayer2(cell / 4.0) + 0.5) / 64.0;
  float d = uv.x - 0.93 * uv.y + 0.055 * sin(4.5 * uv.y + 0.6) + jitter * 0.056;
  float ridge = fract(5.1 * d + 0.21 * sin(6.0 * uv.y + 2.0 * d) - 0.22 * flow);
  float light = smoothstep(0.0, 0.15, ridge) * exp(-3.5 * ridge);
  vec3 ink = mix(vec3(0.14, 0.39, 0.89), vec3(0.012, 0.046, 0.17), smoothstep(0.12, 0.84, d));
  vec3 blue = mix(ink, vec3(0.66, 0.83, 1.0), light * 0.8);
  float coverage = smoothstep(-0.07, 0.36, d) * (0.96 - 0.39 * light);
  float softness = 0.005 + flow * coverage * (1.0 - coverage);
  float printed = smoothstep(threshold - softness, threshold + softness, coverage * (1.0 + jitter * 0.16));
  float opacity = mix(printed, smoothstep(-0.07, 0.36, d), flow);
  float texture = 0.11 * jitter + mix(0.09, 0.025, flow) * grain(gl_FragCoord.xy);
  vec3 color = mix(vec3(0.988), blue + texture, opacity);
  fragColor = vec4(color, 1.0);
}`;

export function HomeFold({ phone }: { phone: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    void import("@paper-design/shaders")
      .then(({ ShaderMount }) => {
        if (cancelled) return;
        const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
        const progress = () => reducedMotion.matches ? 0 : Math.min(1, Math.max(0, window.scrollY / Math.min(480, window.innerHeight * 0.55)));
        let previous = progress();
        const shader = new ShaderMount(element, fold, { u_progress: previous }, undefined, 0, 0, 2, 1_500_000);
        let frame = 0;
        const update = () => {
          if (frame || progress() === previous) return;
          frame = requestAnimationFrame(() => {
            frame = 0;
            previous = progress();
            shader.setUniforms({ u_progress: previous });
          });
        };
        window.addEventListener("scroll", update, { passive: true });
        window.addEventListener("resize", update);
        reducedMotion.addEventListener("change", update);
        dispose = () => {
          window.removeEventListener("scroll", update);
          window.removeEventListener("resize", update);
          reducedMotion.removeEventListener("change", update);
          cancelAnimationFrame(frame);
          shader.dispose();
        };
      })
      .catch(() => {
        if (!cancelled) element.replaceChildren();
      });
    return () => {
      cancelled = true;
      dispose?.();
    };
  }, []);

  return <div ref={host} className={styles.fold} data-phone={phone} aria-hidden="true" />;
}
