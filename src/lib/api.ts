import type {
  AdminOverview,
  CalendarEvent,
  ExternalIds,
  HomeSection,
  MediaDetails,
  MediaItem,
  MediaType,
  ProviderSummary,
  RecommendationRequest,
  ReleasesFeedResponse,
  ResolvedSource,
  SearchFilters,
  SourceRankingWeights,
  SourcesHealthResponse,
  StreamingAlert,
  WatchPartyState,
} from '../shared/types.ts';
import { l4Cache } from './indexedDbCache.ts';

async function apiJson<T>(url: string, init?: RequestInit, timeoutMs = 16_000): Promise<T> {
  const controller = new AbortController();
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers || {}),
      },
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error((data as { error?: string }).error || `Erro HTTP ${res.status}`);
    }
    return data as T;
  } catch (err: unknown) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      if (externalSignal?.aborted) throw err;
      throw new Error('Tempo limite excedido ao consultar o catálogo. Tente novamente.');
    }
    throw err;
  } finally {
    window.clearTimeout(timer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
  }
}

export const luminaApi = {
  getHome: (adFreeOnly = false, region = 'BR', windowDays: 7 | 30 | 90 = 90, bypassCache = false) => {
    const key = `api:home:${adFreeOnly}:${region}:${windowDays}`;
    const fetcher = () =>
      apiJson<{ hero: MediaItem[]; sections: HomeSection[]; generatedAt: string; region: string; releaseWindowDays: number }>(
        `/api/v1/home?adFreeOnly=${adFreeOnly ? 'true' : 'false'}&region=${encodeURIComponent(region)}&windowDays=${windowDays}`,
      );
    return bypassCache ? fetcher() : l4Cache.getOrSetSWR(key, 120, fetcher);
  },

  getSectionPage: (
    sectionId: string,
    page = 1,
    limit = 24,
    adFreeOnly = false,
    region = 'BR',
    windowDays: 7 | 30 | 90 = 90,
  ) =>
    l4Cache.getOrSetSWR(
      `api:sec:${sectionId}:p${page}:l${limit}:${adFreeOnly}:${region}:${windowDays}`,
      120,
      () =>
        apiJson<{ sectionId: string; items: MediaItem[]; page: number; limit: number; total: number; hasMore: boolean }>(
          `/api/v1/sections/${encodeURIComponent(sectionId)}?page=${page}&limit=${limit}&adFreeOnly=${adFreeOnly ? 'true' : 'false'}&region=${encodeURIComponent(region)}&windowDays=${windowDays}`,
        ),
    ),

  getCategory: (category: 'movies' | 'series' | 'animes' | 'playable', sub?: string) =>
    l4Cache.getOrSetSWR(`api:cat:${category}:${sub || 'all'}`, 180, () =>
      apiJson<{ items: MediaItem[]; total: number }>(
        `/api/v1/catalog/${category}${sub ? `?sub=${encodeURIComponent(sub)}` : ''}`,
      ),
    ),

  getSearchSuggestions: (q: string, mode: 'watch_now' | 'full_catalog' = 'full_catalog', signal?: AbortSignal) =>
    apiJson<{
      suggestions: { id: string; title: string; year?: number; mediaType: string; isPlayable: boolean; providerName: string }[];
    }>(`/api/v1/search/suggest?q=${encodeURIComponent(q)}&mode=${mode}`, { signal }),

  search: (filters: SearchFilters, signal?: AbortSignal) => {
    const qs = new URLSearchParams();
    if (filters.query) qs.set('q', filters.query);
    if (filters.mediaType && filters.mediaType !== 'all') qs.set('mediaType', filters.mediaType);
    if (filters.genre) qs.set('genre', filters.genre);
    if (filters.language) qs.set('language', filters.language);
    if (filters.region) qs.set('region', filters.region);
    if (filters.mode) qs.set('mode', filters.mode);
    if (filters.releaseWindowDays) qs.set('releaseWindowDays', String(filters.releaseWindowDays));
    if (filters.providerId && filters.providerId !== 'all') qs.set('providerId', filters.providerId);
    if (filters.yearFrom) qs.set('yearFrom', String(filters.yearFrom));
    if (filters.yearTo) qs.set('yearTo', String(filters.yearTo));
    if (filters.minRating) qs.set('minRating', String(filters.minRating));
    if (filters.maxDuration) qs.set('maxDuration', String(filters.maxDuration));
    if (filters.freeOnly) qs.set('freeOnly', 'true');
    if (filters.adFreeOnly) qs.set('adFreeOnly', 'true');
    if (filters.playableOnly) qs.set('playableOnly', 'true');
    if (filters.page) qs.set('page', String(filters.page));
    if (filters.limit) qs.set('limit', String(filters.limit));
    return apiJson<{ items: MediaItem[]; total: number; page: number; hasMore: boolean; providersQueried: string[] }>(
      `/api/v1/search?${qs.toString()}`,
      { signal },
    );
  },

  getMediaDetails: (id: string, weights?: SourceRankingWeights, lang = 'pt-BR', bypassCache = false) => {
    const qs = new URLSearchParams({ lang });
    if (weights) {
      qs.set('wStability', String(weights.stability));
      qs.set('wQuality', String(weights.quality));
      qs.set('wLanguage', String(weights.language));
      qs.set('wSpeed', String(weights.speed));
      qs.set('wSubtitles', String(weights.subtitles));
      qs.set('wCompatibility', String(weights.compatibility));
    }
    const cacheKey = `api:media:${id}:${lang}`;
    const fetcher = () => apiJson<MediaDetails>(`/api/v1/media/${encodeURIComponent(id)}?${qs.toString()}`);
    return bypassCache ? fetcher() : l4Cache.getOrSetSWR(cacheKey, 240, fetcher);
  },

  validateStream: (url: string) =>
    apiJson<{ ok: boolean; status: number; contentType?: string; latencyMs: number; error?: string }>('/api/v1/sources/validate', {
      method: 'POST',
      body: JSON.stringify({ url }),
    }),

  getCalendar: () =>
    l4Cache.getOrSetSWR('api:calendar', 300, () => apiJson<{ events: CalendarEvent[] }>('/api/v1/calendar')),

  getRecommendations: (body: RecommendationRequest) =>
    apiJson<{ items: MediaItem[]; reason: string }>('/api/v1/recommendations', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  getProviders: () => apiJson<{ providers: ProviderSummary[] }>('/api/v1/providers'),

  testProvider: (id: string) =>
    apiJson<{ provider: ProviderSummary }>(`/api/v1/providers/${encodeURIComponent(id)}/test`, { method: 'POST' }),

  updateProvider: (id: string, patch: { enabled?: boolean; priority?: number; syncIntervalHours?: number }) =>
    apiJson<{ provider: ProviderSummary }>(`/api/v1/providers/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  clearProviderCache: (id: string) =>
    apiJson<{ ok: boolean; removed: number }>(`/api/v1/providers/${encodeURIComponent(id)}/clear-cache`, { method: 'POST' }),

  triggerIncrementalSync: (providerId?: string, pages = 1, resetToPage?: number) =>
    apiJson<{
      ok: boolean;
      report: {
        beforeTotal: number;
        afterTotal: number;
        inserted: number;
        updated: number;
        episodesAdded: number;
        providersSynced: { providerId: string; pageFetched: number; inserted: number; updated: number; status: string; error?: string }[];
      };
      overview: AdminOverview;
    }>('/api/v1/catalog/sync', {
      method: 'POST',
      body: JSON.stringify({ providerId, pages, resetToPage }),
    }, 35_000),

  testJellyfin: (serverUrl: string, apiKey?: string, userId?: string) =>
    apiJson<{
      ok: boolean;
      serverName?: string;
      version?: string;
      libraries?: { id: string; name: string; collectionType?: string }[];
      error?: string;
    }>('/api/v1/libraries/jellyfin/test', {
      method: 'POST',
      body: JSON.stringify({ serverUrl, apiKey, userId }),
    }),

  getJellyfinItems: (serverUrl: string, apiKey: string, userId: string, parentId?: string) =>
    apiJson<{ items: MediaItem[]; sourcesByMediaId: Record<string, ResolvedSource[]> }>('/api/v1/libraries/jellyfin/items', {
      method: 'POST',
      body: JSON.stringify({ serverUrl, apiKey, userId, parentId }),
    }),

  parseM3u: (content: string) =>
    apiJson<{
      entries: { id: string; title: string; group: string; logo?: string; url: string; format: 'hls' | 'mp4' | 'webm' }[];
      total: number;
    }>('/api/v1/libraries/m3u/parse', {
      method: 'POST',
      body: JSON.stringify({ content }),
    }),

  createWatchParty: (mediaId: string, mediaTitle: string, hostName: string) =>
    apiJson<{ roomCode: string; hostId: string; state: WatchPartyState }>('/api/v1/watch-party/rooms', {
      method: 'POST',
      body: JSON.stringify({ mediaId, mediaTitle, hostName }),
    }),

  getWatchParty: (code: string) =>
    apiJson<{ state: WatchPartyState }>(`/api/v1/watch-party/rooms/${encodeURIComponent(code)}`),

  getAdminOverview: () => apiJson<AdminOverview>('/api/v1/admin/overview'),

  runAdminJob: (jobId: string) =>
    apiJson<{ ok: boolean; overview: AdminOverview }>(`/api/v1/admin/jobs/${encodeURIComponent(jobId)}/run`, {
      method: 'POST',
    }, 35_000),

  getReleases: (region = 'BR', bypassCache = false) => {
    const key = `api:releases:${region}`;
    const fetcher = () =>
      apiJson<ReleasesFeedResponse>(`/api/v1/releases?region=${encodeURIComponent(region)}`, undefined, 24_000);
    return bypassCache ? fetcher() : l4Cache.getOrSetSWR(key, 300, fetcher);
  },

  getStreamingAlerts: () => apiJson<{ alerts: StreamingAlert[] }>('/api/v1/alerts'),

  createStreamingAlert: (payload: {
    mediaId: string;
    title: string;
    mediaType: MediaType;
    posterUrl?: string;
    year?: number;
    externalIds?: ExternalIds;
    region?: string;
  }) =>
    apiJson<{ alert: StreamingAlert }>('/api/v1/alerts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteStreamingAlert: (idOrMediaId: string) =>
    apiJson<{ ok: boolean }>(`/api/v1/alerts/${encodeURIComponent(idOrMediaId)}`, {
      method: 'DELETE',
    }),

  checkStreamingAlerts: () =>
    apiJson<{ ok: boolean; checked: number; newlyAvailable: StreamingAlert[]; alerts: StreamingAlert[] }>(
      '/api/v1/alerts/check',
      { method: 'POST' },
      30_000,
    ),

  getSourcesHealth: () => apiJson<SourcesHealthResponse>('/api/health/sources'),

  runJob: (jobId: string) =>
    apiJson<{ ok: boolean; jobId: string; sources: SourcesHealthResponse }>('/api/v1/jobs/run', {
      method: 'POST',
      body: JSON.stringify({ jobId }),
    }, 45_000),
};
