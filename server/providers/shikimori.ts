import type {
  MediaDetails,
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaDetails, normalizedToMediaItem } from './normalizedAdapter.ts';

interface ShikimoriAnime {
  id: number;
  name: string;
  russian?: string;
  english?: string[];
  japanese?: string[];
  description?: string;
  image?: { original?: string; preview?: string };
  url?: string;
  kind?: string;
  score?: string;
  status?: string;
  episodes?: number;
  duration?: number;
  aired_on?: string;
  genres?: { name: string }[];
  videos?: { url?: string; player_url?: string; name?: string; hosting?: string }[];
}

const SHIKIMORI_BASE = 'https://shikimori.one';
const SHIKIMORI_HEADERS = {
  'User-Agent': 'LuminaPlay/2.0 (Open Audiovisual Platform)',
  Accept: 'application/json',
};

export class ShikimoriProvider implements MediaProvider {
  public readonly id = 'shikimori';
  private manifest: ProviderManifest = {
    id: 'shikimori',
    name: 'Shikimori (Animes — 4º Fallback)',
    description: 'Catálogo aberto de animes via Shikimori API (IDs compatíveis com MAL). Atua como 4º nível de fallback (AniList → Jikan → Kitsu → Shikimori).',
    version: '1.0.0',
    officialUrl: 'https://shikimori.one',
    docsUrl: 'https://shikimori.one/api/doc/1.0',
    categories: ['catalog', 'metadata'],
    capabilities: ['search', 'trending', 'catalog', 'details'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 45,
    countries: ['GLOBAL', 'JP'],
    languages: ['ja', 'en'],
    mediaTypes: ['anime'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Shikimori Public API',
    attributionRequired: 'Catálogo complementar de animes fornecido por Shikimori (shikimori.one)',
    priority: 79,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.shikimori, // 1h
    syncIntervalHours: 6,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Shikimori (4º fallback de animes) inicializado.');
  }

  getManifest(): ProviderManifest {
    return { ...this.manifest };
  }

  updateConfig(patch: Partial<Pick<ProviderManifest, 'enabled' | 'priority' | 'syncIntervalHours'>>): void {
    this.manifest = { ...this.manifest, ...patch };
  }

  getCapabilities(): ProviderCapability[] {
    return [...this.manifest.capabilities];
  }

  private mapNormalized(item: ShikimoriAnime): NormalizedTitle | null {
    if (!item.id || !item.name) return null;
    const posterPath = item.image?.original || item.image?.preview;
    const poster = posterPath
      ? posterPath.startsWith('http')
        ? posterPath
        : `${SHIKIMORI_BASE}${posterPath}`
      : undefined;
    const year = item.aired_on ? parseInt(item.aired_on.slice(0, 4), 10) : undefined;
    const scoreNum = item.score ? parseFloat(item.score) : undefined;
    const ytVideo = item.videos?.find((v) => v.hosting === 'youtube' && v.url);
    const ytMatch = ytVideo?.url?.match(/(?:v=|youtu\.be\/|embed\/)([A-Za-z0-9_-]{6,})/);

    return {
      id: `shikimori:${item.id}`,
      source: this.id,
      type: 'anime',
      title: sanitizeText(item.english?.[0] || item.name, 160),
      originalTitle: sanitizeText(item.japanese?.[0] || item.name, 160),
      year: year && year >= 1950 ? year : undefined,
      overview: sanitizeText(item.description || 'Anime catalogado via Shikimori.', 800),
      poster,
      backdrop: poster,
      rating: scoreNum && scoreNum > 0 ? Number(scoreNum.toFixed(1)) : undefined,
      genres: item.genres?.length ? item.genres.map((g) => g.name).slice(0, 4) : ['Anime'],
      externalIds: {
        mal: String(item.id), // Shikimori uses MAL numeric IDs
        shikimori: String(item.id),
      },
      streams: [],
      trailer: ytMatch
        ? {
            site: 'YouTube',
            videoId: ytMatch[1],
            embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(ytMatch[1])}`,
            watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(ytMatch[1])}`,
            title: ytVideo?.name || `Trailer — ${item.name}`,
          }
        : undefined,
      languages: ['ja', 'en'],
      updatedAt: new Date().toISOString(),
    };
  }

  async getTrendingNormalized(limit = 16, page = 1): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled) return [];
    const cacheKey = `shiki:trend:${limit}:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `${SHIKIMORI_BASE}/api/animes?limit=${Math.min(25, limit)}&page=${Math.max(1, page)}&order=popularity&censored=true`;
      const data = await fetchWithResilience<ShikimoriAnime[]>(this.id, url, { headers: SHIKIMORI_HEADERS });
      const list = (data || []).map((a) => this.mapNormalized(a)).filter((x): x is NormalizedTitle => x !== null);
      getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, list.length);
      return list;
    });
  }

  async searchNormalized(query: string, limit = 14): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled || !query.trim()) return [];
    const cacheKey = `shiki:s:${query.toLowerCase()}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `${SHIKIMORI_BASE}/api/animes?search=${encodeURIComponent(query.trim())}&limit=${Math.min(25, limit)}&censored=true`;
      const data = await fetchWithResilience<ShikimoriAnime[]>(this.id, url, { headers: SHIKIMORI_HEADERS });
      return (data || []).map((a) => this.mapNormalized(a)).filter((x): x is NormalizedTitle => x !== null);
    });
  }

  async getTrending(limit = 16, page = 1): Promise<MediaItem[]> {
    const list = await this.getTrendingNormalized(limit, page);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Shikimori',
        sourceUrl: `${SHIKIMORI_BASE}/animes/${n.externalIds.shikimori}`,
        isFree: false,
        releaseType: 'broadcast',
      }),
    );
  }

  async search(query: string, limit = 14): Promise<MediaItem[]> {
    const list = await this.searchNormalized(query, limit);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Shikimori',
        sourceUrl: `${SHIKIMORI_BASE}/animes/${n.externalIds.shikimori}`,
        isFree: false,
        releaseType: 'broadcast',
      }),
    );
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled || !nativeId) return null;
    const cacheKey = `shiki:det:${nativeId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const item = await fetchWithResilience<ShikimoriAnime>(
        this.id,
        `${SHIKIMORI_BASE}/api/animes/${encodeURIComponent(nativeId)}`,
        { headers: SHIKIMORI_HEADERS },
      );
      const norm = this.mapNormalized(item);
      if (!norm) return null;
      const det = normalizedToMediaDetails(norm, {
        providerName: 'Shikimori',
        sourceUrl: `${SHIKIMORI_BASE}${item.url || `/animes/${nativeId}`}`,
        isFree: false,
        releaseType: 'broadcast',
      });
      return {
        ...det,
        totalEpisodes: item.episodes,
        durationMinutes: item.duration,
        status: item.status,
      };
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, `${SHIKIMORI_BASE}/api/animes?limit=1&order=popularity`, { headers: SHIKIMORI_HEADERS });
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
