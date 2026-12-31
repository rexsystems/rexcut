/** Effects the 2D canvas cannot do, drawn with WebGL: color tables with a green screen, and soft blur. */
import { LUT_SIZE, type Look } from "../lib/look";

const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const LOOK = `#version 300 es
precision highp float;
precision highp sampler3D;
in vec2 uv;
uniform sampler2D src;
uniform sampler3D lut;
uniform vec4 crop;
out vec4 color;
void main() {
  vec4 c = texture(src, crop.xy + uv * crop.zw);
  float n = ${LUT_SIZE}.0;
  vec4 g = texture(lut, clamp(c.rgb, 0.0, 1.0) * ((n - 1.0) / n) + 0.5 / n);
  float a = c.a * g.a;
  color = vec4(g.rgb * a, a);
}`;

const BLUR = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D src;
uniform vec2 step;
uniform float sigma;
out vec4 color;
void main() {
  vec4 sum = vec4(0.0);
  float total = 0.0;
  int r = int(ceil(sigma * 3.0));
  for (int i = -r; i <= r; i++) {
    float w = exp(-0.5 * float(i * i) / (sigma * sigma));
    sum += texture(src, uv + step * float(i)) * w;
    total += w;
  }
  color = sum / total;
}`;

export type Source = HTMLVideoElement | HTMLImageElement | HTMLCanvasElement;

export class Gpu {
  readonly canvas: HTMLCanvasElement;
  private luts = new Map<string, WebGLTexture>();
  private src: WebGLTexture;
  private mid: WebGLTexture;
  private frame: WebGLFramebuffer;
  private look: WebGLProgram;
  private blurring: WebGLProgram;

  /** Null when the webview has no WebGL 2; callers then draw without these effects. */
  static create(): Gpu | null {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return null;
    try {
      return new Gpu(gl, canvas);
    } catch {
      return null;
    }
  }

  private constructor(
    private gl: WebGL2RenderingContext,
    canvas: HTMLCanvasElement,
  ) {
    this.canvas = canvas;
    this.look = this.program(LOOK);
    this.blurring = this.program(BLUR);
    this.src = this.texture();
    this.mid = this.texture();
    this.frame = gl.createFramebuffer()!;
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  }

  get lost() {
    return this.gl.isContextLost();
  }

  private program(fragment: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [type, code] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, fragment],
    ] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, code);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? "shader");
    return p;
  }

  private texture(): WebGLTexture {
    const gl = this.gl;
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const [k, v] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
      [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
      [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ])
      gl.texParameteri(gl.TEXTURE_2D, k, v);
    return t;
  }

  private lutTexture(look: Look): WebGLTexture {
    const gl = this.gl;
    let t = this.luts.get(look.id);
    if (t) return t;
    if (this.luts.size > 24) {
      const [id, old] = this.luts.entries().next().value!;
      gl.deleteTexture(old);
      this.luts.delete(id);
    }
    t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_3D, t);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_3D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T, gl.TEXTURE_WRAP_R]) gl.texParameteri(gl.TEXTURE_3D, k, gl.CLAMP_TO_EDGE);
    const bytes = Uint8Array.from(look.table, (v) => Math.round(v * 255));
    // Flipping rows only makes sense for pictures.
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGBA8, LUT_SIZE, LUT_SIZE, LUT_SIZE, 0, gl.RGBA, gl.UNSIGNED_BYTE, bytes);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    this.luts.set(look.id, t);
    return t;
  }

  private size(w: number, h: number) {
    if (this.canvas.width !== w) this.canvas.width = w;
    if (this.canvas.height !== h) this.canvas.height = h;
    this.gl.viewport(0, 0, w, h);
  }

  private upload(source: Source) {
    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  }

  /** The source through a color table, `w` by `h` px. `crop` is x, y, width and height as fractions from the top left. */
  apply(source: Source, look: Look, crop: [number, number, number, number], w: number, h: number): HTMLCanvasElement {
    const gl = this.gl;
    this.size(w, h);
    const lut = this.lutTexture(look);
    this.upload(source);
    gl.useProgram(this.look);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_3D, lut);
    gl.uniform1i(gl.getUniformLocation(this.look, "src"), 0);
    gl.uniform1i(gl.getUniformLocation(this.look, "lut"), 1);
    gl.uniform4f(gl.getUniformLocation(this.look, "crop"), crop[0], 1 - crop[1] - crop[3], crop[2], crop[3]);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return this.canvas;
  }

  /** The source blurred with the given sigma in px. The result is the size of the source. */
  blur(source: HTMLCanvasElement, sigma: number): HTMLCanvasElement {
    const gl = this.gl;
    const { width: w, height: h } = source;
    this.size(w, h);
    this.upload(source);
    gl.useProgram(this.blurring);
    gl.uniform1i(gl.getUniformLocation(this.blurring, "src"), 0);
    gl.uniform1f(gl.getUniformLocation(this.blurring, "sigma"), Math.max(0.1, sigma));
    const step = gl.getUniformLocation(this.blurring, "step");
    gl.bindTexture(gl.TEXTURE_2D, this.mid);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.frame);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.mid, 0);
    gl.bindTexture(gl.TEXTURE_2D, this.src);
    gl.uniform2f(step, 1 / w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.bindTexture(gl.TEXTURE_2D, this.mid);
    gl.uniform2f(step, 0, 1 / h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return this.canvas;
  }

  destroy() {
    this.gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}
