interface CacheRecord<T> {
  value: T;
  expiresAt: number;
  staleUntil: number;
  createdAt: number;
}

export interface ProviderMetricState {
  totalRequests: number;
  failedRequests: number;
  totalResponseMs: number;
  consecutiveFailures: number;
  circuitOpenUntil: number;
  lastSyncAt: string | null;
  lastError: string | null;
  catalogCount: number;
  validSourceCount: number;
  logs: { timestamp: string; level: 'info' | 'warn' | 'error'; message: string }[];
}

/**
 * L1 In-Memory LRU Cache with:
 * - True LRU promotion on read
 * - Stale-While-Revalidate (SWR)
 * - In-flight request deduplication (stampede prevention)
 */
export class MemoryCache {
  private store = new Map<string, CacheRecord<unknown>>();
  private inflight = new Map<string, Promise<unknown>>();
  private readonly maxEntries: number;
  public hits = 0;
  public misses = 0;
  public staleHits = 0;

  constructor(maxEntries = 1200) {
    this.maxEntries = maxEntries;
  }

  get<T>(key: string): T | null {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return null;
    }
    if (Date.now() > entry.expiresAt) {
      this.store.delete(key);
      this.misses++;
      return null;
    }
    // LRU promotion: move to most-recently-used position
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits++;
    return entry.value as T;
  }

  /**
   * Stale-While-Revalidate + Stampede Deduplication:
   * - Fresh hit -> returns immediately
   * - Stale hit -> returns stale immediately & refreshes asynchronously
   * - Miss -> coalesces concurrent callers into a single upstream promise
   */
  async getOrSetSWR<T>(
    key: string,
    ttlSeconds: number,
    fetcher: () => Promise<T>,
    staleGraceSeconds = Math.min(ttlSeconds, 600),
  ): Promise<T> {
    const now = Date.now();
    const entry = this.store.get(key);

    if (entry && now <= entry.expiresAt) {
      this.store.delete(key);
      this.store.set(key, entry);
      this.hits++;
      return entry.value as T;
    }

    if (entry && now <= entry.staleUntil) {
      this.staleHits++;
      if (!this.inflight.has(key)) {
        const bg = fetcher()
          .then((fresh) => {
            this.set(key, fresh, ttlSeconds, staleGraceSeconds);
            return fresh;
          })
          .catch(() => entry.value as T)
          .finally(() => {
            this.inflight.delete(key);
          });
        this.inflight.set(key, bg);
      }
      return entry.value as T;
    }

    const existingFlight = this.inflight.get(key);
    if (existingFlight) {
      this.hits++;
      return existingFlight as Promise<T>;
    }

    this.misses++;
    const promise = fetcher()
      .then((val) => {
        this.set(key, val, ttlSeconds, staleGraceSeconds);
        return val;
      })
      .finally(() => {
        this.inflight.delete(key);
      });

    this.inflight.set(key, promise);
    return promise;
  }

  set<T>(key: string, value: T, ttlSeconds: number, staleGraceSeconds = Math.min(ttlSeconds, 600)): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey) this.store.delete(oldestKey);
    }
    const now = Date.now();
    this.store.set(key, {
      value,
      createdAt: now,
      expiresAt: now + ttlSeconds * 1000,
      staleUntil: now + (ttlSeconds + staleGraceSeconds) * 1000,
    });
  }

  clearByPrefix(prefix: string): number {
    let removed = 0;
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) {
        this.store.delete(key);
        removed++;
      }
    }
    return removed;
  }

  clearAll(): number {
    const count = this.store.size;
    this.store.clear();
    return count;
  }

  size(): number {
    return this.store.size;
  }

  hitRate(): number {
    const total = this.hits + this.staleHits + this.misses;
    return total > 0 ? Number((((this.hits + this.staleHits) / total) * 100).toFixed(1)) : 0;
  }
}

export const globalCache = new MemoryCache(1200);

const metricsMap = new Map<string, ProviderMetricState>();

export const SOURCE_TTL_SECONDS = {
  // Lançamentos, calendários e trending = 1h
  releases: 3600,
  tvmaze: 3600,
  anilist: 3600,
  kitsu: 3600,
  shikimori: 3600,
  trakt: 3600,
  simkl: 10800, // 3h
  tmdb_releases: 3600,
  // Watch providers BR = 12h
  watch_providers: 43200,
  streaming_availability: 43200,
  // Metadados = 24h
  cinemeta: 86400,
  kinocheck: 86400,
  youtube: 86400,
  youtube_data: 86400,
  library_of_congress: 86400,
  europeana: 86400,
  vimeo: 86400,
  wikidata: 86400,
  wikipedia_pt: 86400,
  mdblist: 604800, // 7d
  opensubtitles: 86400,
  // Datasets diários = 24h
  imdb_datasets: 86400,
  ancine: 86400,
  anime_offline_db: 86400,
  // Arte e Watchmode (até 30 dias)
  fanart: 604800,
  watchmode: 2592000, // 30 days max
} as const;

// Per-provider concurrency limiter and per-minute rate limiter to protect external APIs
const activeByProvider = new Map<string, number>();
const queueByProvider = new Map<string, (() => void)[]>();
const rateWindowByProvider = new Map<string, number[]>();

const MAX_CONCURRENCY_PER_PROVIDER: Record<string, number> = {
  internet_archive: 4,
  peertube: 3,
  library_of_congress: 2,
  europeana: 2,
  vimeo: 2,
  tvmaze: 4,
  anilist: 2,
  kitsu: 2,
  shikimori: 2,
  anime_offline_db: 1,
  cinemeta: 3,
  wikidata: 2,
  wikipedia_pt: 3,
  kinocheck: 2,
  youtube: 2,
  youtube_data: 2,
  imdb_datasets: 1,
  ancine: 2,
  trakt: 2,
  simkl: 3,
  watchmode: 2,
  streaming_availability: 2,
  opensubtitles: 2,
  mdblist: 2,
  fanart: 3,
  tmdb: 5,
  omdb: 2,
};

const MAX_RPM_PER_PROVIDER: Record<string, number> = {
  anilist: 60,
  kitsu: 60,
  shikimori: 45,
  library_of_congress: 20,
  europeana: 30,
  vimeo: 40,
  wikidata: 20,
  wikipedia_pt: 60,
  kinocheck: 45,
  youtube: 40,
  youtube_data: 40,
  trakt: 90,
  simkl: 60,
  watchmode: 30,
  streaming_availability: 30,
  opensubtitles: 30,
  mdblist: 45,
  fanart: 60,
};

async function enforceRateLimit(providerId: string): Promise<void> {
  const maxRpm = MAX_RPM_PER_PROVIDER[providerId];
  if (!maxRpm) return;
  const now = Date.now();
  const windowStart = now - 60_000;
  const timestamps = (rateWindowByProvider.get(providerId) || []).filter((t) => t > windowStart);
  if (timestamps.length >= maxRpm) {
    const waitMs = Math.min(3500, Math.max(150, timestamps[0] + 60_000 - now));
    await new Promise((r) => setTimeout(r, waitMs));
  }
  timestamps.push(Date.now());
  rateWindowByProvider.set(providerId, timestamps);
}

async function acquireSlot(providerId: string): Promise<() => void> {
  const cap = MAX_CONCURRENCY_PER_PROVIDER[providerId] ?? 3;
  const active = activeByProvider.get(providerId) || 0;
  if (active < cap) {
    activeByProvider.set(providerId, active + 1);
    return () => releaseSlot(providerId);
  }
  await new Promise<void>((resolve) => {
    const q = queueByProvider.get(providerId) || [];
    q.push(resolve);
    queueByProvider.set(providerId, q);
  });
  activeByProvider.set(providerId, (activeByProvider.get(providerId) || 0) + 1);
  return () => releaseSlot(providerId);
}

function releaseSlot(providerId: string): void {
  const next = Math.max(0, (activeByProvider.get(providerId) || 1) - 1);
  activeByProvider.set(providerId, next);
  const q = queueByProvider.get(providerId);
  if (q && q.length > 0) {
    const wake = q.shift();
    wake?.();
  }
}

export function getProviderMetrics(providerId: string): ProviderMetricState {
  let state = metricsMap.get(providerId);
  if (!state) {
    state = {
      totalRequests: 0,
      failedRequests: 0,
      totalResponseMs: 0,
      consecutiveFailures: 0,
      circuitOpenUntil: 0,
      lastSyncAt: null,
      lastError: null,
      catalogCount: 0,
      validSourceCount: 0,
      logs: [],
    };
    metricsMap.set(providerId, state);
  }
  return state;
}

export function addProviderLog(providerId: string, level: 'info' | 'warn' | 'error', message: string): void {
  const m = getProviderMetrics(providerId);
  m.logs.unshift({
    timestamp: new Date().toISOString(),
    level,
    message: message.slice(0, 260),
  });
  if (m.logs.length > 40) m.logs.length = 40;
}

export function isCircuitOpen(providerId: string): boolean {
  const m = getProviderMetrics(providerId);
  return Date.now() < m.circuitOpenUntil;
}

/**
 * Resilient external API fetch with:
 * - Circuit breaker + Retry-After header support
 * - Per-provider concurrency semaphore
 * - Progressive retry with backoff on transient 5xx / network timeout
 * - Configurable timeout
 */
export async function fetchWithResilience<T>(
  providerId: string,
  url: string,
  options: RequestInit = {},
  timeoutMs = 9500,
  retries = 2,
): Promise<T> {
  const metrics = getProviderMetrics(providerId);
  if (Date.now() < metrics.circuitOpenUntil) {
    throw new Error(`Circuit breaker ativo para ${providerId}`);
  }

  const release = await acquireSlot(providerId);
  try {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      await enforceRateLimit(providerId);
      const start = Date.now();
      metrics.totalRequests++;

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);

      try {
        const res = await fetch(url, {
          ...options,
          signal: options.signal ?? controller.signal,
          headers: {
            'User-Agent': 'LuminaPlay/2.0 (Open Audiovisual Platform; +https://luminaplay.app)',
            Accept: 'application/json',
            ...(options.headers || {}),
          },
        });

        const elapsed = Date.now() - start;
        metrics.totalResponseMs += elapsed;

        if (res.status === 429) {
          const retryAfterRaw = res.headers.get('retry-after');
          const retrySec = retryAfterRaw ? Math.min(180, Math.max(15, parseInt(retryAfterRaw, 10) || 60)) : 60;
          metrics.failedRequests++;
          metrics.consecutiveFailures++;
          metrics.lastError = `HTTP 429 Rate Limit (Retry-After ${retrySec}s)`;
          metrics.circuitOpenUntil = Date.now() + retrySec * 1000;
          addProviderLog(providerId, 'warn', `Limite HTTP 429 em ${elapsed}ms. Circuit breaker por ${retrySec}s.`);
          throw new Error(`Rate limit (429) em ${providerId}`);
        }

        if (!res.ok) {
          metrics.failedRequests++;
          metrics.consecutiveFailures++;
          metrics.lastError = `HTTP ${res.status} ${res.statusText}`;
          if (metrics.consecutiveFailures >= 4) {
            metrics.circuitOpenUntil = Date.now() + 45_000;
          }
          addProviderLog(providerId, 'error', `Erro HTTP ${res.status} em ${elapsed}ms`);
          if (res.status >= 500 && attempt < retries) {
            lastErr = new Error(`HTTP ${res.status} de ${providerId}`);
            const backoffMs = Math.round(450 * Math.pow(2, attempt) + Math.random() * 200);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
          throw new Error(`HTTP ${res.status} de ${providerId}`);
        }

        metrics.consecutiveFailures = 0;
        metrics.lastSyncAt = new Date().toISOString();
        metrics.lastError = null;
        return (await res.json()) as T;
      } catch (err: unknown) {
        lastErr = err;
        const elapsed = Date.now() - start;
        if (!(err instanceof Error && (err.message.includes('HTTP ') || err.message.includes('Rate limit')))) {
          metrics.totalResponseMs += elapsed;
          metrics.failedRequests++;
          metrics.consecutiveFailures++;
          const msg = err instanceof Error ? err.message : 'Erro de rede';
          metrics.lastError = msg;
          if (metrics.consecutiveFailures >= 4) {
            metrics.circuitOpenUntil = Date.now() + 45_000;
          }
          addProviderLog(providerId, 'error', `Falha de conexão (${elapsed}ms): ${msg}`);
          if (attempt < retries && !(err instanceof Error && err.name === 'AbortError' && options.signal?.aborted)) {
            const backoffMs = Math.round(400 * Math.pow(2, attempt) + Math.random() * 180);
            await new Promise((r) => setTimeout(r, backoffMs));
            continue;
          }
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  } finally {
    release();
  }
}

export async function fetchTextWithResilience(
  providerId: string,
  url: string,
  options: RequestInit = {},
  timeoutMs = 12000,
  retries = 2,
): Promise<{ text: string; contentType: string }> {
  const metrics = getProviderMetrics(providerId);
  if (Date.now() < metrics.circuitOpenUntil) {
    throw new Error(`Circuit breaker ativo para ${providerId}`);
  }
  const release = await acquireSlot(providerId);
  try {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      await enforceRateLimit(providerId);
      const start = Date.now();
      metrics.totalRequests++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(url, {
          ...options,
          signal: options.signal ?? controller.signal,
          headers: {
            'User-Agent': 'LuminaPlay/2.0 (Open Audiovisual Platform; +https://luminaplay.app)',
            ...(options.headers || {}),
          },
        });
        const elapsed = Date.now() - start;
        metrics.totalResponseMs += elapsed;
        if (!res.ok) {
          metrics.failedRequests++;
          metrics.consecutiveFailures++;
          metrics.lastError = `HTTP ${res.status} ${res.statusText}`;
          if (res.status >= 500 && attempt < retries) {
            lastErr = new Error(`HTTP ${res.status} de ${providerId}`);
            await new Promise((r) => setTimeout(r, Math.round(450 * Math.pow(2, attempt))));
            continue;
          }
          throw new Error(`HTTP ${res.status} de ${providerId}`);
        }
        metrics.consecutiveFailures = 0;
        metrics.lastSyncAt = new Date().toISOString();
        metrics.lastError = null;
        return { text: await res.text(), contentType: res.headers.get('content-type') || 'text/plain' };
      } catch (err: unknown) {
        lastErr = err;
        if (attempt < retries) {
          await new Promise((r) => setTimeout(r, Math.round(450 * Math.pow(2, attempt))));
          continue;
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastErr;
  } finally {
    release();
  }
}

export function getAllRecentProviderLogs(): { timestamp: string; providerId: string; level: 'info' | 'warn' | 'error'; message: string }[] {
  const all: { timestamp: string; providerId: string; level: 'info' | 'warn' | 'error'; message: string }[] = [];
  for (const [providerId, m] of metricsMap.entries()) {
    for (const log of m.logs.slice(0, 10)) {
      all.push({ ...log, providerId });
    }
  }
  return all.sort((a, b) => b.timestamp.localeCompare(a.timestamp)).slice(0, 60);
}
