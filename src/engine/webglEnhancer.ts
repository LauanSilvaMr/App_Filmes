import type { EnhancementSettings } from '../shared/types';

const VERTEX_SHADER_SRC = `
attribute vec2 a_position;
attribute vec2 a_texCoord;
varying vec2 v_texCoord;
void main() {
  gl_Position = vec4(a_position, 0.0, 1.0);
  v_texCoord = a_texCoord;
}
`;

// Real-time GLSL Shader: Unsharp/Lanczos-like Sharpening, Anime4K-style Sobel Edge Boost,
// Lightweight Bilateral Denoise/Deband, Film Restoration, Color Grading, and GPU Split-Screen Compare
const FRAGMENT_SHADER_SRC = `
precision mediump float;
varying vec2 v_texCoord;
uniform sampler2D u_texture;
uniform vec2 u_texelSize;

uniform float u_sharpening;
uniform float u_denoise;
uniform float u_deband;
uniform float u_animeBoost;
uniform float u_contrast;
uniform float u_brightness;
uniform float u_saturation;
uniform float u_temperature;
uniform float u_gamma;
uniform float u_shadows;
uniform float u_highlights;
uniform float u_restoration;
uniform float u_splitCompare;
uniform float u_splitPos;

float luma(vec3 c) {
  return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
  vec3 orig = texture2D(u_texture, v_texCoord).rgb;

  // Split-screen: left side shows original untouched frame, right side shows enhanced frame
  if (u_splitCompare > 0.5 && v_texCoord.x < u_splitPos) {
    gl_FragColor = vec4(orig, 1.0);
    return;
  }

  vec2 t = u_texelSize;
  vec3 cN = texture2D(u_texture, v_texCoord + vec2(0.0, -t.y)).rgb;
  vec3 cS = texture2D(u_texture, v_texCoord + vec2(0.0,  t.y)).rgb;
  vec3 cE = texture2D(u_texture, v_texCoord + vec2( t.x, 0.0)).rgb;
  vec3 cW = texture2D(u_texture, v_texCoord + vec2(-t.x, 0.0)).rgb;

  vec3 col = orig;

  // 1. Edge-preserving bilateral denoise & debanding
  if (u_denoise > 0.01 || u_deband > 0.01 || u_restoration > 0.5) {
    float strength = clamp(u_denoise * 0.55 + u_deband * 0.35 + (u_restoration > 0.5 ? 0.18 : 0.0), 0.0, 0.8);
    float wN = exp(-dot(cN - orig, cN - orig) * 28.0);
    float wS = exp(-dot(cS - orig, cS - orig) * 28.0);
    float wE = exp(-dot(cE - orig, cE - orig) * 28.0);
    float wW = exp(-dot(cW - orig, cW - orig) * 28.0);
    float wSum = 1.0 + wN + wS + wE + wW;
    vec3 smoothed = (orig + cN * wN + cS * wS + cE * wE + cW * wW) / wSum;
    col = mix(col, smoothed, strength);
  }

  // 2. Unsharp mask / detail sharpening
  if (u_sharpening > 0.01) {
    vec3 blur = (cN + cS + cE + cW) * 0.25;
    vec3 highPass = col - blur;
    col = clamp(col + highPass * (u_sharpening * 1.45), 0.0, 1.0);
  }

  // 3. Anime4K-style Sobel line & contour darkening/reinforcement
  if (u_animeBoost > 0.01) {
    float gx = luma(cE) - luma(cW);
    float gy = luma(cS) - luma(cN);
    float edge = clamp(sqrt(gx * gx + gy * gy) * 3.2, 0.0, 1.0);
    col = mix(col, col * (1.0 - edge * 0.42), u_animeBoost);
    // Subtle vibrance for anime line art
    vec3 avg = vec3(luma(col));
    col = clamp(mix(avg, col, 1.0 + u_animeBoost * 0.15), 0.0, 1.0);
  }

  // 4. Old-Film Restoration balance
  if (u_restoration > 0.5) {
    col = clamp((col - 0.03) * 1.06, 0.0, 1.0);
  }

  // 5. Color grading: brightness, contrast, gamma, shadows/highlights, temperature, saturation
  col += (u_brightness - 0.5) * 0.45;
  col = (col - 0.5) * (1.0 + (u_contrast - 0.5) * 1.1) + 0.5;
  col = clamp(col, 0.0, 1.0);

  float gammaPow = clamp(1.0 - (u_gamma - 0.5) * 0.7, 0.55, 1.65);
  col = pow(max(col, vec3(0.0001)), vec3(gammaPow));

  float lum = luma(col);
  float shadowMask = clamp(1.0 - lum * 2.0, 0.0, 1.0);
  float highMask = clamp((lum - 0.5) * 2.0, 0.0, 1.0);
  col += shadowMask * (u_shadows - 0.5) * 0.35;
  col += highMask * (u_highlights - 0.5) * 0.35;

  float tempShift = (u_temperature - 0.5) * 0.16;
  col.r += tempShift;
  col.b -= tempShift;

  float satFactor = 1.0 + (u_saturation - 0.5) * 1.3;
  col = mix(vec3(luma(col)), col, satFactor);

  // Subtle vertical divider line during split comparison
  if (u_splitCompare > 0.5 && abs(v_texCoord.x - u_splitPos) < 0.002) {
    col = vec3(0.95, 0.95, 1.0);
  }

  gl_FragColor = vec4(clamp(col, 0.0, 1.0), 1.0);
}
`;

export function buildCssHardwareFilter(settings: EnhancementSettings): string {
  if (settings.mode === 'original') return 'none';
  const contrast = 1 + (settings.contrast - 50) * 0.012 + (settings.sharpening * 0.0025) + (settings.restorationMode ? 0.06 : 0);
  const brightness = 1 + (settings.brightness - 50) * 0.01 + (settings.shadows - 50) * 0.003;
  const saturate = 1 + (settings.saturation - 50) * 0.015 + (settings.animeLineBoost * 0.002);
  const tempWarm = settings.temperature > 50 ? (settings.temperature - 50) * 0.006 : 0;
  const hueDeg = (settings.temperature - 50) * -0.18;

  const parts = [
    `contrast(${contrast.toFixed(3)})`,
    `brightness(${brightness.toFixed(3)})`,
    `saturate(${saturate.toFixed(3)})`,
  ];
  if (tempWarm > 0.01) parts.push(`sepia(${Math.min(0.25, tempWarm).toFixed(3)})`);
  if (Math.abs(hueDeg) > 0.5) parts.push(`hue-rotate(${hueDeg.toFixed(1)}deg)`);
  return parts.join(' ');
}

export class WebGLEnhancer {
  private canvas: HTMLCanvasElement;
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private uniforms: Record<string, WebGLUniformLocation | null> = {};
  public isWebGLReady = false;
  public corsRestricted = false;
  private lastWidth = 0;
  private lastHeight = 0;

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
    this.init();
  }

  private compileShader(gl: WebGLRenderingContext, type: number, src: string): WebGLShader | null {
    const sh = gl.createShader(type);
    if (!sh) return null;
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  private init(): void {
    try {
      const gl =
        this.canvas.getContext('webgl2', { alpha: false, antialias: false, preserveDrawingBuffer: false }) ||
        this.canvas.getContext('webgl', { alpha: false, antialias: false, preserveDrawingBuffer: false });
      if (!gl) return;

      const vs = this.compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER_SRC);
      const fs = this.compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER_SRC);
      if (!vs || !fs) return;

      const prog = gl.createProgram();
      if (!prog) return;
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return;

      gl.useProgram(prog);

      const posBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      const posLoc = gl.getAttribLocation(prog, 'a_position');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

      const texBuf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, texBuf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), gl.STATIC_DRAW);
      const texLoc = gl.getAttribLocation(prog, 'a_texCoord');
      gl.enableVertexAttribArray(texLoc);
      gl.vertexAttribPointer(texLoc, 2, gl.FLOAT, false, 0, 0);

      const texture = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

      const names = [
        'u_texelSize',
        'u_sharpening',
        'u_denoise',
        'u_deband',
        'u_animeBoost',
        'u_contrast',
        'u_brightness',
        'u_saturation',
        'u_temperature',
        'u_gamma',
        'u_shadows',
        'u_highlights',
        'u_restoration',
        'u_splitCompare',
        'u_splitPos',
      ];
      for (const n of names) {
        this.uniforms[n] = gl.getUniformLocation(prog, n);
      }

      this.gl = gl;
      this.program = prog;
      this.texture = texture;
      this.isWebGLReady = true;
    } catch {
      this.isWebGLReady = false;
    }
  }

  /**
   * Renders one video frame through the WebGL2/WebGL shader pipeline.
   * Returns { ok, processMs, outputWidth, outputHeight }.
   * If CORS blocks pixel upload (`SecurityError`), marks corsRestricted=true immediately so caller falls back honestly.
   */
  renderFrame(
    video: HTMLVideoElement,
    settings: EnhancementSettings,
  ): { ok: boolean; processMs: number; outputWidth: number; outputHeight: number } {
    if (!this.isWebGLReady || !this.gl || !this.program || !this.texture || this.corsRestricted) {
      return { ok: false, processMs: 0, outputWidth: video.videoWidth || 0, outputHeight: video.videoHeight || 0 };
    }
    if (video.readyState < 2 || video.videoWidth === 0 || video.videoHeight === 0) {
      return { ok: false, processMs: 0, outputWidth: 0, outputHeight: 0 };
    }

    const start = performance.now();
    const gl = this.gl;
    const targetW = Math.min(3840, Math.round(video.videoWidth * settings.upscaleFactor));
    const targetH = Math.min(2160, Math.round(video.videoHeight * settings.upscaleFactor));

    if (this.lastWidth !== targetW || this.lastHeight !== targetH) {
      this.canvas.width = targetW;
      this.canvas.height = targetH;
      gl.viewport(0, 0, targetW, targetH);
      this.lastWidth = targetW;
      this.lastHeight = targetH;
    }

    try {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    } catch {
      // Cross-origin media without ACAO headers -> honest fallback to CSS hardware filter
      this.corsRestricted = true;
      return { ok: false, processMs: 0, outputWidth: video.videoWidth, outputHeight: video.videoHeight };
    }

    gl.useProgram(this.program);
    gl.uniform2f(this.uniforms.u_texelSize, 1 / Math.max(1, video.videoWidth), 1 / Math.max(1, video.videoHeight));
    gl.uniform1f(this.uniforms.u_sharpening, settings.sharpening / 100);
    gl.uniform1f(this.uniforms.u_denoise, settings.denoise / 100);
    gl.uniform1f(this.uniforms.u_deband, settings.deband / 100);
    gl.uniform1f(this.uniforms.u_animeBoost, settings.animeLineBoost / 100);
    gl.uniform1f(this.uniforms.u_contrast, settings.contrast / 100);
    gl.uniform1f(this.uniforms.u_brightness, settings.brightness / 100);
    gl.uniform1f(this.uniforms.u_saturation, settings.saturation / 100);
    gl.uniform1f(this.uniforms.u_temperature, settings.temperature / 100);
    gl.uniform1f(this.uniforms.u_gamma, settings.gamma / 100);
    gl.uniform1f(this.uniforms.u_shadows, settings.shadows / 100);
    gl.uniform1f(this.uniforms.u_highlights, settings.highlights / 100);
    gl.uniform1f(this.uniforms.u_restoration, settings.restorationMode ? 1 : 0);
    gl.uniform1f(this.uniforms.u_splitCompare, settings.splitCompare ? 1 : 0);
    gl.uniform1f(this.uniforms.u_splitPos, settings.splitPosition / 100);

    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    return {
      ok: true,
      processMs: Number((performance.now() - start).toFixed(2)),
      outputWidth: targetW,
      outputHeight: targetH,
    };
  }

  resetCorsFlag(): void {
    this.corsRestricted = false;
  }

  destroy(): void {
    if (this.gl && this.texture) {
      this.gl.deleteTexture(this.texture);
    }
    if (this.gl && this.program) {
      this.gl.deleteProgram(this.program);
    }
    this.gl = null;
    this.isWebGLReady = false;
  }
}
