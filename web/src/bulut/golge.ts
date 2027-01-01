import {DILIM, HALKA} from './kod';
import {CAP_ORANI, DALGA, G_KLAVUZ, G_VERI, KIVRIM, PUS, R0, R1, TUR} from './toz';

const f = (x: number) => (Number.isInteger(x) ? x + '.0' : String(x));
/**
 * Hareketin tamamı burada: işlemci kare başına yalnız dört sayı kümesi yollar. resim.ts ile satır satır aynıdır.
 * `genis`: pus nokta değil dörtgen basılır; zayıf GPU noktayı ~100 pikselde keser, ortadaki ışık 600 pikseldir.
 */
export const tepe = (genis: boolean) => `
precision highp float;
attribute vec4 a; attribute vec4 b; attribute vec2 c;
uniform vec4 isik; uniform vec4 o; uniform vec3 vurgu; uniform vec4 faz[${(HALKA * DILIM) / 2}];
varying vec3 renk;${genis ? ' attribute vec2 k; varying vec2 kose;' : ''}
vec2 al(float h, float d) {
  float i = h * ${f(DILIM)} + mod(d, ${f(DILIM)});
  float j = floor(i * 0.5);
  vec4 v = faz[int(j)];
  return i - j * 2.0 < 0.5 ? v.xy : v.zw;
}
void main() {
  float T = o.x, r, q, e;
  float ac = 0.33 + 0.03 * sin(T * 0.33);
  float s = fract(a.x + T * 0.07 * (b.x - 0.5) + 8.0);
  if (b.w > 1.5) {
    r = ac * 1.12 * sqrt(a.x) * (0.75 + 0.25 * b.x);
    q = a.y + T * 0.1 * (b.x - 0.5);
    e = 1.0 - 0.6 * smoothstep(0.1, 1.0, r / ac);
  } else {
    r = ac + (1.03 - ac) * s;
    q = a.y + acos(min(1.0, ac / r)) + 0.35 * (r - ac) + 0.05 * sin(T * 0.27);
    r += a.z * 0.02;
    q += a.z * 0.03;
    e = smoothstep(0.0, 0.05, s) * (1.0 - smoothstep(0.72, 1.0, s));
  }
  vec2 p = r * vec2(cos(q), sin(q));
  p += a.w * 0.022 * vec2(sin(T * 0.31), cos(T * 0.23)) + 0.01 * vec2(sin(T * 0.6 + b.x * 40.0), cos(T * 0.5 + b.x * 57.0));
  r = length(p);
  q = atan(p.y, p.x);
  float h = clamp((r - ${f(R0)}) * ${f(HALKA / (R1 - R0))} - 0.5, 0.0, ${f(HALKA - 1)});
  float d = (q - ${f(KIVRIM)} * r) * ${f(DILIM / TUR)} + ${f(DILIM * 2)} - 0.5;
  float h0 = min(floor(h), ${f(HALKA - 2)}), d0 = floor(d);
  float u = smoothstep(0.15, 0.85, h - h0), w = smoothstep(0.15, 0.85, d - d0);
  vec2 z = mix(mix(al(h0, d0), al(h0, d0 + 1.0), w), mix(al(h0 + 1.0, d0), al(h0 + 1.0, d0 + 1.0), w), u);
  float y = 3.0 * q - ${f(DALGA)} * r;
  // Pus hücreden geniştir; yanıp sönerse komşunun bitini bozar.
  float g = b.y > ${f(PUS)} ? 0.0 : smoothstep(0.2, 0.36, r) * o.y * (1.0 - abs(o.z));
  float L = b.z * e * (1.0 + g * (${f(G_VERI)} * (z.x * isik.x - z.y * isik.y) + ${f(G_KLAVUZ)} * (cos(y) * isik.z + sin(y) * isik.w)));
  vec3 R = mix(vec3(1.0, 0.87, 0.62), vurgu, smoothstep(0.24, 0.56, r + 0.1 * a.z + 0.72 * max(0.0, b.y - ${f(PUS)})));
  R = mix(vec3(1.0, 0.95, 0.84), R, smoothstep(0.0, 0.5, r + 1.2 * max(0.0, b.y - ${f(PUS)})));
  R = mix(R, vurgu * vec3(0.25, 0.52, 0.9), smoothstep(0.66, 1.0, r + 0.08 * a.z));
  float m = clamp(o.y * 1.5 - 0.5 * b.x, 0.0, 1.0);
  m = 1.0 - (1.0 - m) * (1.0 - m) * (1.0 - m);
  p = mix(p * (1.25 + 0.5 * b.x) + 0.5 * vec2(a.w, a.z), p, m);
  L *= m * m * (1.0 - smoothstep(0.96, 1.07, length(p)));
  float n = clamp(o.z * 1.35 - 0.35 * b.x, 0.0, 1.0);
  n = o.z < 0.0 ? step(0.5, -o.z) : n * n * (3.0 - 2.0 * n);
  p = mix(p, c, n);
  L = mix(L, b.y > ${f(PUS)} ? 0.04 : b.z * 1.15, n) * (o.z < 0.0 ? abs(1.0 + 2.0 * o.z) : 1.0);
  renk = mix(R, vurgu, n) * L;
  gl_Position = vec4(p.x * ${f(CAP_ORANI)}, -p.y * ${f(CAP_ORANI)}, 0.0, 1.0);
  L = b.y * mix(1.0, b.y > 0.1 ? 0.3 : 1.0, n);
  ${genis ? 'kose = k; gl_Position.xy += k * L;' : 'gl_PointSize = max(1.5, L * o.w);'}
}`;
export const benek = (genis: boolean) => `
precision mediump float;
varying vec3 renk;${genis ? ' varying vec2 kose;' : ''}
void main() {
  vec2 d = ${genis ? 'kose' : 'gl_PointCoord * 2.0 - 1.0'};
  float k = max(0.0, 1.0 - dot(d, d));
  gl_FragColor = vec4(renk * k * k, 1.0);
}`;
