/**
 * Lightweight WebGL2 / WebGL1 video upscaler using an AMD FSR-inspired
 * RCAS (Robust Contrast Adaptive Sharpening) fragment shader.
 *
 * Designed to overlay a `<video>` element for low-resolution streams without
 * external dependencies. Uses `requestVideoFrameCallback` when available to
 * avoid redundant texture uploads, and cleanly releases all GPU resources and
 * the WebGL context on `destroy()`.
 */

export interface WebGlUpscalerOptions {
  /**
   * Sharpening strength in `[0, 1]`. Default is `0.55` (crisp detail without
   * ringing/haloing on compressed video).
   */
  sharpness?: number;
  /** Called if WebGL context is lost or the video frame cannot be uploaded (e.g. CORS). */
  onUnavailable?: (reason: string) => void;
}

type VideoFrameCallbackVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (callback: (now: number, metadata: unknown) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

let cachedSupport: boolean | null = null;

/** Checks once whether WebGL2 or WebGL1 is usable in this environment. */
export function isWebGlUpscalerSupported(): boolean {
  if (cachedSupport !== null) return cachedSupport;
  if (typeof document === 'undefined') {
    cachedSupport = false;
    return false;
  }
  try {
    const probe = document.createElement('canvas');
    probe.width = 2;
    probe.height = 2;
    const attrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
    };
    const gl =
      (probe.getContext('webgl2', attrs) as WebGL2RenderingContext | null)
      ?? (probe.getContext('webgl', attrs) as WebGLRenderingContext | null);
    if (!gl) {
      cachedSupport = false;
      return false;
    }
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    cachedSupport = true;
    return true;
  } catch {
    cachedSupport = false;
    return false;
  }
}

const VERTEX_SHADER_GL1 = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
  v_uv = vec2(a_position.x * 0.5 + 0.5, 0.5 - a_position.y * 0.5);
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_GL1 = `
precision mediump float;
uniform sampler2D u_texture;
uniform vec2 u_texelSize;
uniform float u_sharpness;
varying vec2 v_uv;

float luma(vec3 c) {
  return 0.5 * c.g + 0.25 * (c.r + c.b);
}

void main() {
  vec3 e = texture2D(u_texture, v_uv).rgb;
  vec3 b = texture2D(u_texture, v_uv + vec2(0.0, -u_texelSize.y)).rgb;
  vec3 d = texture2D(u_texture, v_uv + vec2(-u_texelSize.x, 0.0)).rgb;
  vec3 f = texture2D(u_texture, v_uv + vec2(u_texelSize.x, 0.0)).rgb;
  vec3 h = texture2D(u_texture, v_uv + vec2(0.0, u_texelSize.y)).rgb;

  float le = luma(e);
  float lb = luma(b);
  float ld = luma(d);
  float lf = luma(f);
  float lh = luma(h);

  float mn4 = min(min(lb, ld), min(lf, lh));
  float mx4 = max(max(lb, ld), max(lf, lh));

  float hitMin = min(mn4, le) / max(4.0 * mx4, 0.0001);
  float hitMax = (1.0 - max(mx4, le)) / min(4.0 * mn4 - 4.0, -0.0001);
  float lobe = clamp(max(-hitMin, hitMax), -0.1875, 0.0) * u_sharpness;

  // Noise attenuation: soften sharpening on very low-contrast flat areas.
  float contrast = mx4 - mn4;
  float nz = clamp((contrast - 0.015) / 0.06, 0.0, 1.0);
  lobe *= nz;

  vec3 color = (e + lobe * (b + d + f + h)) / (1.0 + 4.0 * lobe);
  gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

const VERTEX_SHADER_GL2 = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = vec2(a_position.x * 0.5 + 0.5, 0.5 - a_position.y * 0.5);
  gl_Position = vec4(a_position, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_GL2 = `#version 300 es
precision mediump float;
uniform sampler2D u_texture;
uniform vec2 u_texelSize;
uniform float u_sharpness;
in vec2 v_uv;
out vec4 fragColor;

float luma(vec3 c) {
  return 0.5 * c.g + 0.25 * (c.r + c.b);
}

void main() {
  vec3 e = texture(u_texture, v_uv).rgb;
  vec3 b = texture(u_texture, v_uv + vec2(0.0, -u_texelSize.y)).rgb;
  vec3 d = texture(u_texture, v_uv + vec2(-u_texelSize.x, 0.0)).rgb;
  vec3 f = texture(u_texture, v_uv + vec2(u_texelSize.x, 0.0)).rgb;
  vec3 h = texture(u_texture, v_uv + vec2(0.0, u_texelSize.y)).rgb;

  float le = luma(e);
  float lb = luma(b);
  float ld = luma(d);
  float lf = luma(f);
  float lh = luma(h);

  float mn4 = min(min(lb, ld), min(lf, lh));
  float mx4 = max(max(lb, ld), max(lf, lh));

  float hitMin = min(mn4, le) / max(4.0 * mx4, 0.0001);
  float hitMax = (1.0 - max(mx4, le)) / min(4.0 * mn4 - 4.0, -0.0001);
  float lobe = clamp(max(-hitMin, hitMax), -0.1875, 0.0) * u_sharpness;

  float contrast = mx4 - mn4;
  float nz = clamp((contrast - 0.015) / 0.06, 0.0, 1.0);
  lobe *= nz;

  vec3 color = (e + lobe * (b + d + f + h)) / (1.0 + 4.0 * lobe);
  fragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}
`;

function compileShader(
  gl: WebGLRenderingContext | WebGL2RenderingContext,
  type: number,
  source: string,
): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

const MAX_CANVAS_WIDTH = 3840;
const MAX_CANVAS_HEIGHT = 2160;

export class WebGlUpscaler {
  private readonly video: VideoFrameCallbackVideo;
  private readonly canvas: HTMLCanvasElement;
  private readonly onUnavailable?: (reason: string) => void;
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vertexShader: WebGLShader | null = null;
  private fragmentShader: WebGLShader | null = null;
  private buffer: WebGLBuffer | null = null;
  private texture: WebGLTexture | null = null;
  private texelLoc: WebGLUniformLocation | null = null;
  private sharpnessLoc: WebGLUniformLocation | null = null;
  private sharpness: number;
  private destroyed = false;
  private rafId: number | null = null;
  private vfcId: number | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private hasRenderedFrame = false;
  /** Canvas box in CSS px, kept by the ResizeObserver so frames skip a forced layout read. */
  private boxWidth = 0;
  private boxHeight = 0;
  /** Size of the allocated texture; same-size frames reuse it via texSubImage2D. */
  private textureWidth = 0;
  private textureHeight = 0;

  constructor(video: HTMLVideoElement, canvas: HTMLCanvasElement, options: WebGlUpscalerOptions = {}) {
    this.video = video as VideoFrameCallbackVideo;
    this.canvas = canvas;
    this.sharpness = Math.min(1, Math.max(0, options.sharpness ?? 0.55));
    this.onUnavailable = options.onUnavailable;

    if (!this.initWebGl()) {
      this.onUnavailable?.('WebGL bağlamı başlatılamadı');
      return;
    }

    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.video.addEventListener('seeked', this.handleStaticFrame);
    this.video.addEventListener('loadeddata', this.handleStaticFrame);
    this.video.addEventListener('resize', this.handleStaticFrame);
    this.video.addEventListener('playing', this.handlePlaying);

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        const rect = entries[entries.length - 1]?.contentRect;
        if (rect) {
          this.boxWidth = rect.width;
          this.boxHeight = rect.height;
        }
        if (!this.destroyed) this.renderFrame();
      });
      this.resizeObserver.observe(this.canvas);
    }

    this.scheduleNextFrame();
  }

  /** Whether WebGL initialized and is actively rendering. */
  get active(): boolean {
    return !this.destroyed && this.gl !== null;
  }

  /** Adjusts RCAS sharpening strength in `[0, 1]`. */
  setSharpness(value: number): void {
    this.sharpness = Math.min(1, Math.max(0, value));
    if (!this.destroyed && this.hasRenderedFrame) this.renderFrame();
  }

  private initWebGl(): boolean {
    const attrs: WebGLContextAttributes = {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: false,
      powerPreference: 'high-performance',
    };
    const gl2 = this.canvas.getContext('webgl2', attrs) as WebGL2RenderingContext | null;
    const isGl2 = Boolean(gl2);
    const gl: WebGLRenderingContext | WebGL2RenderingContext | null =
      gl2 ?? (this.canvas.getContext('webgl', attrs) as WebGLRenderingContext | null);
    if (!gl) return false;

    const vs = compileShader(gl, gl.VERTEX_SHADER, isGl2 ? VERTEX_SHADER_GL2 : VERTEX_SHADER_GL1);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, isGl2 ? FRAGMENT_SHADER_GL2 : FRAGMENT_SHADER_GL1);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }

    const program = gl.createProgram();
    if (!program) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }

    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }

    const buffer = gl.createBuffer();
    const texture = gl.createTexture();
    if (!buffer || !texture) {
      if (buffer) gl.deleteBuffer(buffer);
      if (texture) gl.deleteTexture(texture);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return false;
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(program, 'a_position');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    gl.useProgram(program);
    const samplerLoc = gl.getUniformLocation(program, 'u_texture');
    if (samplerLoc) gl.uniform1i(samplerLoc, 0);

    this.gl = gl;
    this.program = program;
    this.vertexShader = vs;
    this.fragmentShader = fs;
    this.buffer = buffer;
    this.texture = texture;
    this.texelLoc = gl.getUniformLocation(program, 'u_texelSize');
    this.sharpnessLoc = gl.getUniformLocation(program, 'u_sharpness');
    return true;
  }

  private readonly handleContextLost = (event: Event) => {
    event.preventDefault();
    this.fail('WebGL bağlamı kayboldu');
  };

  private readonly handleStaticFrame = () => {
    if (!this.destroyed) this.renderFrame();
  };

  private syncCanvasSize(videoWidth: number, videoHeight: number): void {
    // Reading layout every video frame forces a style/layout flush; use the
    // ResizeObserver's cached box and only measure until it has reported.
    if (!this.boxWidth || !this.boxHeight) {
      const rect = this.canvas.getBoundingClientRect();
      this.boxWidth = rect.width;
      this.boxHeight = rect.height;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const boxW = Math.max(1, Math.round(this.boxWidth * dpr));
    const boxH = Math.max(1, Math.round(this.boxHeight * dpr));
    const aspect = videoWidth / videoHeight;

    let targetW = boxW;
    let targetH = Math.round(boxW / aspect);
    if (targetH > boxH) {
      targetH = boxH;
      targetW = Math.round(boxH * aspect);
    }

    // Keep at least native video resolution and cap at 4K for performance.
    targetW = Math.min(MAX_CANVAS_WIDTH, Math.max(videoWidth, targetW));
    targetH = Math.min(MAX_CANVAS_HEIGHT, Math.max(videoHeight, targetH));

    if (this.canvas.width !== targetW || this.canvas.height !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
    }
  }

  private renderFrame(): void {
    const gl = this.gl;
    if (this.destroyed || !gl || gl.isContextLost()) return;
    if (this.video.readyState < 2 || !this.video.videoWidth || !this.video.videoHeight) return;

    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    this.syncCanvasSize(vw, vh);

    try {
      gl.viewport(0, 0, this.canvas.width, this.canvas.height);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      // Reallocate the texture only when the video size changes (quality switch);
      // otherwise upload into the existing storage.
      if (this.textureWidth === vw && this.textureHeight === vh) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
      } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.video);
        this.textureWidth = vw;
        this.textureHeight = vh;
      }

      gl.useProgram(this.program);
      if (this.texelLoc) gl.uniform2f(this.texelLoc, 1 / vw, 1 / vh);
      if (this.sharpnessLoc) gl.uniform1f(this.sharpnessLoc, this.sharpness);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      this.hasRenderedFrame = true;
    } catch {
      this.fail('Bu kaynakta WebGL keskinleştirme kullanılamıyor');
    }
  }

  private readonly handlePlaying = () => this.scheduleNextFrame();

  private scheduleNextFrame(): void {
    if (this.destroyed || !this.gl || this.rafId !== null || this.vfcId !== null) return;
    if (typeof this.video.requestVideoFrameCallback === 'function') {
      this.vfcId = this.video.requestVideoFrameCallback(() => {
        this.vfcId = null;
        if (this.destroyed) return;
        this.renderFrame();
        this.scheduleNextFrame();
      });
    } else {
      this.rafId = window.requestAnimationFrame(() => {
        this.rafId = null;
        if (this.destroyed) return;
        if (!this.video.paused || !this.hasRenderedFrame) this.renderFrame();
        if (this.video.paused || this.video.ended || this.video.readyState < 2) return;
        this.scheduleNextFrame();
      });
    }
  }

  private fail(reason: string): void {
    if (this.destroyed) return;
    this.destroy();
    this.onUnavailable?.(reason);
  }

  /** Stops the render loop and releases all WebGL objects and the context. */
  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;

    if (this.vfcId !== null && typeof this.video.cancelVideoFrameCallback === 'function') {
      try {
        this.video.cancelVideoFrameCallback(this.vfcId);
      } catch {
        /* ignore */
      }
      this.vfcId = null;
    }
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;

    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost, false);
    this.video.removeEventListener('seeked', this.handleStaticFrame);
    this.video.removeEventListener('loadeddata', this.handleStaticFrame);
    this.video.removeEventListener('resize', this.handleStaticFrame);
    this.video.removeEventListener('playing', this.handlePlaying);

    const gl = this.gl;
    if (gl) {
      if (this.texture) gl.deleteTexture(this.texture);
      if (this.buffer) gl.deleteBuffer(this.buffer);
      if (this.program) gl.deleteProgram(this.program);
      if (this.vertexShader) gl.deleteShader(this.vertexShader);
      if (this.fragmentShader) gl.deleteShader(this.fragmentShader);
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }

    this.gl = null;
    this.program = null;
    this.vertexShader = null;
    this.fragmentShader = null;
    this.buffer = null;
    this.texture = null;
    this.texelLoc = null;
    this.sharpnessLoc = null;
  }
}
