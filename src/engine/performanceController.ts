import type { EnhancementSettings } from '../shared/types';

export function getFrameBudgetMs(fps: number): number {
  if (fps >= 110) return 8.33;
  if (fps >= 55) return 16.67;
  if (fps >= 28) return 33.33;
  return 41.67;
}

/**
 * Monitors per-frame processing latency & dropped frames with hysteresis
 * so the player automatically reduces shader intensity before stuttering occurs.
 */
export class PerformanceController {
  private overloadStreak = 0;
  private lastDropped = 0;
  private lastThrottleAt = 0;

  evaluate(
    frameProcessMs: number,
    nativeFps: number,
    droppedFrames: number,
    settings: EnhancementSettings,
  ): { nextSettings: EnhancementSettings | null; reason: string | null } {
    const budget = getFrameBudgetMs(nativeFps || 30);
    const deltaDropped = Math.max(0, droppedFrames - this.lastDropped);
    this.lastDropped = droppedFrames;

    const isOverBudget = frameProcessMs > budget * 0.82 || deltaDropped >= 4;
    if (isOverBudget) {
      this.overloadStreak++;
    } else {
      this.overloadStreak = Math.max(0, this.overloadStreak - 1);
    }

    const now = Date.now();
    // Hysteresis: require 4 consecutive hot samples & 6s cooldown between step-downs
    if (this.overloadStreak >= 4 && now - this.lastThrottleAt > 6000) {
      this.overloadStreak = 0;
      this.lastThrottleAt = now;

      if (settings.upscaleFactor > 1) {
        return {
          nextSettings: { ...settings, upscaleFactor: 1 },
          reason: `Redução automática de escala (frame ${frameProcessMs.toFixed(1)}ms > orçamento ${budget.toFixed(1)}ms)`,
        };
      }
      if (settings.denoise > 0 || settings.deband > 0) {
        return {
          nextSettings: { ...settings, denoise: 0, deband: 0 },
          reason: `Redução automática de filtros de ruído para preservar fluidez`,
        };
      }
      if (settings.sharpening > 15) {
        return {
          nextSettings: { ...settings, sharpening: 15 },
          reason: `Nitidez ajustada automaticamente para evitar quedas de FPS`,
        };
      }
    }

    return { nextSettings: null, reason: null };
  }

  reset(): void {
    this.overloadStreak = 0;
    this.lastDropped = 0;
  }
}

export function readNetworkMetrics(video: HTMLVideoElement, bitrateKbps?: number): {
  bufferAheadSec: number;
  estimatedBandwidthMbps: number | null;
  estimatedDataMbPerHour: number | null;
} {
  let bufferAheadSec = 0;
  try {
    const cur = video.currentTime || 0;
    for (let i = 0; i < video.buffered.length; i++) {
      if (video.buffered.start(i) <= cur + 0.5 && video.buffered.end(i) >= cur) {
        bufferAheadSec = Number((video.buffered.end(i) - cur).toFixed(1));
        break;
      }
    }
  } catch {
    bufferAheadSec = 0;
  }

  const conn = (navigator as Navigator & { connection?: { downlink?: number } }).connection;
  const estimatedBandwidthMbps = typeof conn?.downlink === 'number' ? Number(conn.downlink.toFixed(1)) : null;

  // Compute realistic MB/hour from bitrate if known, else estimate from video height
  let kbps = bitrateKbps || 0;
  if (!kbps && video.videoHeight > 0) {
    if (video.videoHeight >= 2160) kbps = 14000;
    else if (video.videoHeight >= 1080) kbps = 4500;
    else if (video.videoHeight >= 720) kbps = 2200;
    else kbps = 950;
  }
  const estimatedDataMbPerHour = kbps > 0 ? Math.round((kbps * 3600) / 8192) : null;

  return { bufferAheadSec, estimatedBandwidthMbps, estimatedDataMbPerHour };
}
