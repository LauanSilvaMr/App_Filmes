import type { DeviceProfile, DeviceTier, EnhancementSettings, LuminaAiMode } from '../shared/types';

function detectOs(ua: string): string {
  if (/Windows/i.test(ua)) return 'Windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macOS';
  if (/Android/i.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'iOS';
  if (/CrOS/i.test(ua)) return 'ChromeOS';
  if (/Linux/i.test(ua)) return 'Linux';
  return 'Desconhecido';
}

function detectBrowser(ua: string): string {
  if (/Edg\//i.test(ua)) return 'Edge';
  if (/OPR\//i.test(ua)) return 'Opera';
  if (/Firefox\//i.test(ua)) return 'Firefox';
  if (/Chrome\//i.test(ua)) return 'Chrome';
  if (/Safari\//i.test(ua)) return 'Safari';
  return 'Navegador Web';
}

function runMicroBenchmark(): number {
  const start = performance.now();
  let acc = 0;
  for (let i = 0; i < 65_000; i++) {
    acc += Math.sin(i * 0.01) * Math.cos(i * 0.02);
  }
  // Prevent dead-code elimination
  if (acc === Number.NEGATIVE_INFINITY) console.debug(acc);
  return Number((performance.now() - start).toFixed(2));
}

function probeGpu(): { webgl: boolean; webgl2: boolean; renderer: string; hardwareAcceleration: boolean } {
  try {
    const canvas = document.createElement('canvas');
    const gl2 = canvas.getContext('webgl2', { powerPreference: 'high-performance' });
    const gl = gl2 || canvas.getContext('webgl');
    if (!gl) return { webgl: false, webgl2: false, renderer: 'Sem WebGL', hardwareAcceleration: false };
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || 'GPU WebGL') : 'GPU WebGL';
    const isSoftware = /swiftshader|llvmpipe|software|mesa offscreen|basic render/i.test(renderer);
    return {
      webgl: true,
      webgl2: Boolean(gl2),
      renderer,
      hardwareAcceleration: !isSoftware,
    };
  } catch {
    return { webgl: false, webgl2: false, renderer: 'Indisponível', hardwareAcceleration: false };
  }
}

async function measureRefreshRate(): Promise<number> {
  if (typeof requestAnimationFrame === 'undefined') return 60;
  return new Promise((resolve) => {
    const times: number[] = [];
    let count = 0;
    const step = (ts: number) => {
      times.push(ts);
      count++;
      if (count < 8) {
        requestAnimationFrame(step);
      } else {
        const deltas: number[] = [];
        for (let i = 1; i < times.length; i++) deltas.push(times[i] - times[i - 1]);
        const avg = deltas.reduce((a, b) => a + b, 0) / Math.max(1, deltas.length);
        const hz = Math.round(1000 / Math.max(4, avg));
        if (hz >= 110) resolve(120);
        else if (hz >= 85) resolve(90);
        else if (hz >= 50) resolve(60);
        else resolve(30);
      }
    };
    requestAnimationFrame(step);
  });
}

let cachedProfile: DeviceProfile | null = null;

export async function analyzeDeviceProfile(): Promise<DeviceProfile> {
  if (cachedProfile) return cachedProfile;

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const nav = navigator as Navigator & {
    deviceMemory?: number;
    gpu?: unknown;
    connection?: { saveData?: boolean };
    getBattery?: () => Promise<{ level: number; charging: boolean }>;
  };

  const logicalCores = nav.hardwareConcurrency || 4;
  const deviceMemoryGb = typeof nav.deviceMemory === 'number' ? nav.deviceMemory : null;
  const gpu = probeGpu();
  const benchmarkMs = runMicroBenchmark();
  const estimatedRefreshHz = await measureRefreshRate();

  let batteryLevel: number | null = null;
  let batteryCharging: boolean | null = null;
  try {
    const bat = await nav.getBattery?.();
    if (bat) {
      batteryLevel = Math.round(bat.level * 100);
      batteryCharging = bat.charging;
    }
  } catch {
    // Battery API unavailable
  }

  const supportsWebGPU = Boolean(nav.gpu);
  const supportsWebCodecs = typeof window !== 'undefined' && 'VideoDecoder' in window;
  const supportsMediaCapabilities = typeof navigator !== 'undefined' && 'mediaCapabilities' in navigator;
  const saveData = Boolean(nav.connection?.saveData);

  // Classify real device tier
  let score = 0;
  if (logicalCores >= 8) score += 3;
  else if (logicalCores >= 4) score += 2;
  else score += 1;

  if (deviceMemoryGb !== null) {
    if (deviceMemoryGb >= 8) score += 3;
    else if (deviceMemoryGb >= 4) score += 2;
    else score += 1;
  } else {
    score += 2;
  }

  if (gpu.webgl2 && gpu.hardwareAcceleration) score += 3;
  else if (gpu.webgl) score += 1;

  if (benchmarkMs < 8) score += 2;
  else if (benchmarkMs < 18) score += 1;

  if (saveData || (batteryLevel !== null && batteryLevel < 20 && !batteryCharging)) {
    score = Math.min(score, 4);
  }

  let tier: DeviceTier = 'intermediate';
  if (score >= 10) tier = 'high_performance';
  else if (score >= 8) tier = 'advanced';
  else if (score >= 5) tier = 'intermediate';
  else tier = 'basic';

  cachedProfile = {
    os: detectOs(ua),
    browser: detectBrowser(ua),
    logicalCores,
    deviceMemoryGb,
    screenWidth: typeof window !== 'undefined' ? window.screen.width : 1280,
    screenHeight: typeof window !== 'undefined' ? window.screen.height : 720,
    pixelRatio: typeof window !== 'undefined' ? Number((window.devicePixelRatio || 1).toFixed(2)) : 1,
    estimatedRefreshHz,
    supportsWebGL: gpu.webgl,
    supportsWebGL2: gpu.webgl2,
    supportsWebGPU,
    supportsWebCodecs,
    supportsMediaCapabilities,
    hardwareAcceleration: gpu.hardwareAcceleration,
    gpuRenderer: gpu.renderer,
    batteryLevel,
    batteryCharging,
    saveData,
    tier,
    benchmarkMs,
  };

  return cachedProfile;
}

export function getPresetForMode(mode: LuminaAiMode, tier: DeviceTier = 'intermediate'): EnhancementSettings {
  const base: EnhancementSettings = {
    mode,
    upscaleFactor: 1,
    sharpening: 0,
    denoise: 0,
    deband: 0,
    animeLineBoost: 0,
    contrast: 50,
    brightness: 50,
    saturation: 50,
    temperature: 50,
    gamma: 50,
    shadows: 50,
    highlights: 50,
    restorationMode: false,
    splitCompare: false,
    splitPosition: 50,
  };

  if (mode === 'original') return base;
  if (mode === 'eco') {
    return { ...base, mode: 'eco', sharpening: 10, contrast: 52 };
  }
  if (mode === 'balanced') {
    return {
      ...base,
      mode: 'balanced',
      upscaleFactor: tier === 'basic' ? 1 : 1.5,
      sharpening: 30,
      denoise: 15,
      deband: 15,
      contrast: 54,
      saturation: 53,
    };
  }
  if (mode === 'cinema') {
    return {
      ...base,
      mode: 'cinema',
      upscaleFactor: tier === 'basic' ? 1 : 1.5,
      sharpening: 25,
      denoise: 20,
      deband: 25,
      contrast: 58,
      brightness: 49,
      saturation: 54,
      temperature: 54,
      gamma: 48,
      shadows: 46,
      highlights: 54,
    };
  }
  if (mode === 'ultra') {
    return {
      ...base,
      mode: 'ultra',
      upscaleFactor: tier === 'high_performance' || tier === 'advanced' ? 2 : 1.5,
      sharpening: 52,
      denoise: 25,
      deband: 30,
      contrast: 56,
      saturation: 56,
      highlights: 54,
    };
  }
  if (mode === 'ai') {
    return {
      ...base,
      mode: 'ai',
      upscaleFactor: tier === 'basic' ? 1 : 2,
      sharpening: 60,
      denoise: 35,
      deband: 35,
      contrast: 57,
      saturation: 55,
      shadows: 54,
      highlights: 53,
      restorationMode: true,
    };
  }
  if (mode === 'anime') {
    return {
      ...base,
      mode: 'anime',
      upscaleFactor: tier === 'basic' ? 1 : 2,
      sharpening: 45,
      denoise: 20,
      deband: 40,
      animeLineBoost: 68,
      contrast: 55,
      saturation: 62,
    };
  }
  if (mode === 'auto') {
    if (tier === 'basic') return getPresetForMode('eco', tier);
    if (tier === 'high_performance') return getPresetForMode('ultra', tier);
    return getPresetForMode('balanced', tier);
  }
  return base;
}
