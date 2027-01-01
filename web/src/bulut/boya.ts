import {benek, tepe} from './golge';
import {resimle} from './resim';
import {BUGU, gucu, OGE, PARCACIK, tozKur, ZEMIN, type An} from './toz';

/** Tuvale tek kare basan arka uç: WebGL ya da küçük 2D yedek. */
export interface Boya {
  /** `n`: kaç parçacık; zayıf GPU'da düşürülür. */
  ciz(a: An, n: number): void;
  birak(): void;
}

export const YEDEK_N = 300, YEDEK_PARCACIK = 5500, YEDEK_GUC = 1.5;

function derle(g: WebGLRenderingContext, genis: boolean): WebGLProgram | null {
  const p = g.createProgram();
  if (!p) return null;
  for (const [tur, metin] of [[g.VERTEX_SHADER, tepe(genis)], [g.FRAGMENT_SHADER, benek(genis)]] as const) {
    const s = g.createShader(tur);
    if (!s) return null;
    g.shaderSource(s, metin);
    g.compileShader(s);
    g.attachShader(p, s);
    g.deleteShader(s);
  }
  ['a', 'b', 'c', 'k'].forEach((ad, i) => g.bindAttribLocation(p, i, ad));
  g.linkProgram(p);
  return g.getProgramParameter(p, g.LINK_STATUS) ? p : null;
}

const birakGl = (g: WebGLRenderingContext) => g.getExtension('WEBGL_lose_context')?.loseContext();

let webglVar: boolean | undefined;
/**
 * Bir kez WebGL isteyen tuval bir daha 2D vermez; bu yüzden gölgeleyici önce ayrı bir tuvalde gerçekten
 * derlenir. Yazılımla öykünülen WebGL küçük 2D tuvalden ağırdır, o da yedeğe düşer.
 */
export function webglOlur(): boolean {
  if (webglVar !== undefined) return webglVar;
  const g = document.createElement('canvas').getContext('webgl', {failIfMajorPerformanceCaveat: true});
  webglVar = !!g && !!derle(g, false) && !!derle(g, true);
  if (g) birakGl(g);
  return webglVar;
}

/** Pusun dörtgenleri: her parçacık altı köşeye açılır, sona köşenin yeri eklenir. */
const dortgen = (d: Float32Array) => {
  const k = new Float32Array(BUGU * 6 * (OGE + 2));
  for (let i = 0; i < BUGU * 6; i++) {
    k.set(d.subarray(Math.floor(i / 6) * OGE, Math.floor(i / 6) * OGE + OGE), i * (OGE + 2));
    k.set([[-1, -1], [1, -1], [-1, 1], [-1, 1], [1, -1], [1, 1]][i % 6]!, i * (OGE + 2) + OGE);
  }
  return k;
};

export function glBoya(tuval: HTMLCanvasElement, faz: Float32Array): Boya | null {
  const g = tuval.getContext('webgl', {alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power'});
  if (!g || g.isContextLost()) return null;
  const toz = tozKur(PARCACIK), katman = (genis: boolean) => {
    const p = derle(g, genis);
    if (!p) return null;
    const t = g.createBuffer(), u = (ad: string) => g.getUniformLocation(p, ad), isik = u('isik'), o = u('o'), vurgu = u('vurgu'), boy = genis ? OGE + 2 : OGE;
    g.useProgram(p);
    g.bindBuffer(g.ARRAY_BUFFER, t);
    g.bufferData(g.ARRAY_BUFFER, genis ? dortgen(toz) : toz.subarray(BUGU * OGE), g.STATIC_DRAW);
    g.uniform4fv(u('faz[0]'), faz);
    return {
      ciz(a: An, n: number) {
        g.useProgram(p);
        g.bindBuffer(g.ARRAY_BUFFER, t);
        [4, 4, 2, 2].forEach((k, i) => {
          if (i === 3 && !genis) return g.disableVertexAttribArray(i);
          g.enableVertexAttribArray(i);
          g.vertexAttribPointer(i, k, g.FLOAT, false, boy * 4, i === 3 ? OGE * 4 : i * 16);
        });
        g.uniform4fv(isik, genis ? a.isik : a.isik.map((v) => v * gucu(n + BUGU)));
        g.uniform4f(o, a.hareket, a.topla, a.bilet, tuval.width);
        g.uniform3f(vurgu, ...a.vurgu);
        g.drawArrays(genis ? g.TRIANGLES : g.POINTS, 0, n);
      },
      birak() {
        g.deleteBuffer(t);
        g.deleteProgram(p);
      },
    };
  };
  const pus = katman(true), tane = katman(false);
  if (!pus || !tane) return null;
  g.enable(g.BLEND);
  g.blendFunc(g.ONE, g.ONE);
  g.clearColor(ZEMIN[0] / 255, ZEMIN[1] / 255, ZEMIN[2] / 255, 1);
  return {
    ciz(a, n) {
      g.viewport(0, 0, tuval.width, tuval.height);
      g.clear(g.COLOR_BUFFER_BIT);
      pus.ciz(a, BUGU * 6);
      tane.ciz(a, n - BUGU);
    },
    birak() {
      pus.birak();
      tane.birak();
      birakGl(g);
    },
  };
}

export function ikiBoya(tuval: HTMLCanvasElement, faz: Float32Array): Boya | null {
  const c = tuval.getContext('2d', {alpha: false});
  if (!c) return null;
  tuval.width = tuval.height = YEDEK_N;
  const r = c.createImageData(YEDEK_N, YEDEK_N), toz = tozKur(YEDEK_PARCACIK), tane = toz.subarray(BUGU * OGE), pus = new Uint8ClampedArray(r.data.length);
  let pusAni = NaN;
  return {
    ciz(a) {
      // Pus yükün yarısıdır ama 0,2 sn'de bir pikselden az kayar: geliş ve bilet dışında her karede yeniden basılmaz.
      if (a.topla < 1 || a.bilet || !(Math.abs(a.hareket - pusAni) < 0.19)) {
        resimle(toz, BUGU, faz, a, YEDEK_N, pus);
        pusAni = a.topla < 1 || a.bilet ? NaN : a.hareket;
      }
      r.data.set(pus);
      resimle(tane, YEDEK_PARCACIK - BUGU, faz, a, YEDEK_N, r.data, YEDEK_GUC, false);
      c.putImageData(r, 0, 0);
    },
    birak() {
      tuval.width = tuval.height = 0;
    },
  };
}
