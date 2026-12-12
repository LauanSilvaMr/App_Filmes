// Intelligent Prefetcher: respects Save-Data, Eco Mode, low battery, and cancels stale requests

import { l4Cache } from './indexedDbCache';

class IntelligentPrefetcher {
  private activeControllers = new Map<string, AbortController>();
  private ecoMode = false;
  private lowBattery = false;

  constructor() {
    if (typeof navigator !== 'undefined' && 'getBattery' in navigator) {
      const nav = navigator as Navigator & { getBattery?: () => Promise<{ level: number; charging: boolean }> };
      nav.getBattery?.()
        .then((b) => {
          this.lowBattery = !b.charging && b.level < 0.2;
        })
        .catch(() => {});
    }
  }

  setEcoMode(enabled: boolean): void {
    this.ecoMode = enabled;
    if (enabled) this.cancelAll();
  }

  canPrefetch(): boolean {
    if (this.ecoMode || this.lowBattery) return false;
    if (typeof navigator !== 'undefined') {
      const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
      if (conn?.saveData) return false;
      if (conn?.effectiveType === 'slow-2g' || conn?.effectiveType === '2g') return false;
    }
    return true;
  }

  prefetchMediaDetails(mediaId: string): void {
    if (!this.canPrefetch() || !mediaId) return;
    const cacheKey = `api:media:${mediaId}:pt-BR`;
    if (this.activeControllers.has(cacheKey)) return;

    const ctrl = new AbortController();
    this.activeControllers.set(cacheKey, ctrl);

    void l4Cache
      .get(cacheKey)
      .then((existing) => {
        if (existing && !existing.isStale) {
          this.activeControllers.delete(cacheKey);
          return;
        }
        return fetch(`/api/v1/media/${encodeURIComponent(mediaId)}?lang=pt-BR`, { signal: ctrl.signal })
          .then((res) => (res.ok ? res.json() : null))
          .then((data) => {
            if (data) return l4Cache.set(cacheKey, data, 300);
          });
      })
      .catch(() => {})
      .finally(() => {
        this.activeControllers.delete(cacheKey);
      });
  }

  prefetchNextEpisodeUrl(streamUrl: string): void {
    if (!this.canPrefetch() || !streamUrl) return;
    // Use <link rel="prefetch"> hint or lightweight HEAD warm-up without burning data
    try {
      const existing = document.querySelector(`link[rel="prefetch"][href="${CSS.escape(streamUrl)}"]`);
      if (existing) return;
      const link = document.createElement('link');
      link.rel = 'prefetch';
      link.as = 'fetch';
      link.href = streamUrl;
      document.head.appendChild(link);
    } catch {
      // Non-fatal
    }
  }

  cancelAll(): void {
    for (const ctrl of this.activeControllers.values()) {
      ctrl.abort();
    }
    this.activeControllers.clear();
  }
}

export const prefetcher = new IntelligentPrefetcher();
