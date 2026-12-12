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

interface KitsuAnimeNode {
  id: string;
  attributes: {
    canonicalTitle?: string;
    titles?: { en?: string; en_jp?: string; ja_jp?: string };
    synopsis?: string;
    description?: string;
    averageRating?: string;
    startDate?: string;
    episodeCount?: number;
    episodeLength?: number;
    status?: string;
    subtype?: string;
    posterImage?: { large?: string; medium?: string; original?: string };
    coverImage?: { large?: string; original?: string };
    youtubeVideoId?: string;
    slug?: string;
  };
}

interface KitsuResponse {
  data?: KitsuAnimeNode[];
}

interface KitsuSingleResponse {
  data?: KitsuAnimeNode;
}

const KITSU_HEADERS = {
  Accept: 'application/vnd.api+json',
  'Content-Type': 'application/vnd.api+json',
};

export class KitsuProvider implements MediaProvider {
  public readonly id = 'kitsu';
  private manifest: ProviderManifest = {
    id: 'kitsu',
    name: 'Kitsu (Animes — 3º Fallback)',
    description: 'Catálogo aberto de animes via Kitsu JSON:API com trailers oficiais YouTube. Atua como 3º nível de fallback (AniList → Jikan → Kitsu).',
    version: '1.0.0',
    officialUrl: 'https://kitsu.io',
    docsUrl: 'https://kitsu.docs.apiary.io/',
    categories: ['catalog', 'metadata', 'trailer'],
    capabilities: ['search', 'trending', 'catalog', 'details', 'trailers'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'JP'],
    languages: ['ja', 'en'],
    mediaTypes: ['anime'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Kitsu Public API (JSON:API)',
    attributionRequired: 'Catálogo complementar de animes fornecido por Kitsu (kitsu.io)',
    priority: 81,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.kitsu, // 1h
    syncIntervalHours: 6,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Kitsu (3º fallback de animes) inicializado.');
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

  private mapNormalized(node: KitsuAnimeNode): NormalizedTitle | null {
    const a = node.attributes;
    const title = a?.titles?.en || a?.canonicalTitle || a?.titles?.en_jp;
    if (!node.id || !title) return null;
    const year = a.startDate ? parseInt(a.startDate.slice(0, 4), 10) : undefined;
    const rating = a.averageRating ? Number((parseFloat(a.averageRating) / 10).toFixed(1)) : undefined;
    const ytId = a.youtubeVideoId?.trim();

    return {
      id: `kitsu:${node.id}`,
      source: this.id,
      type: 'anime',
      title: sanitizeText(title, 160),
      originalTitle: sanitizeText(a.titles?.ja_jp || a.canonicalTitle || title, 160),
      year: year && year >= 1950 ? year : undefined,
      overview: sanitizeText(a.synopsis || a.description || 'Anime catalogado via Kitsu.', 800),
      poster: a.posterImage?.large || a.posterImage?.original || a.posterImage?.medium,
      backdrop: a.coverImage?.large || a.coverImage?.original || a.posterImage?.large,
      rating: rating && Number.isFinite(rating) ? rating : undefined,
      genres: ['Anime', a.subtype ? a.subtype.toUpperCase() : 'TV'].filter(Boolean),
      externalIds: { kitsu: String(node.id) },
      streams: [],
      trailer: ytId
        ? {
            site: 'YouTube',
            videoId: ytId,
            embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(ytId)}`,
            watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(ytId)}`,
            title: `Trailer Oficial — ${sanitizeText(title, 90)}`,
          }
        : undefined,
      languages: ['ja', 'en'],
      updatedAt: new Date().toISOString(),
    };
  }

  async getTrendingNormalized(limit = 16, page = 1): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled) return [];
    const offset = Math.max(0, (page - 1) * limit);
    const cacheKey = `kitsu:trend:${limit}:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://kitsu.io/api/edge/anime?sort=popularityRank&page[limit]=${Math.min(20, limit)}&page[offset]=${offset}`;
      const res = await fetchWithResilience<KitsuResponse>(this.id, url, { headers: KITSU_HEADERS });
      const list = (res.data || []).map((n) => this.mapNormalized(n)).filter((x): x is NormalizedTitle => x !== null);
      getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, list.length);
      return list;
    });
  }

  async searchNormalized(query: string, limit = 14): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled || !query.trim()) return [];
    const cacheKey = `kitsu:s:${query.toLowerCase()}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://kitsu.io/api/edge/anime?filter[text]=${encodeURIComponent(query.trim())}&page[limit]=${Math.min(20, limit)}`;
      const res = await fetchWithResilience<KitsuResponse>(this.id, url, { headers: KITSU_HEADERS });
      return (res.data || []).map((n) => this.mapNormalized(n)).filter((x): x is NormalizedTitle => x !== null);
    });
  }

  async getTrending(limit = 16, page = 1): Promise<MediaItem[]> {
    const list = await this.getTrendingNormalized(limit, page);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Kitsu',
        sourceUrl: `https://kitsu.io/anime/${n.externalIds.kitsu}`,
        isFree: false,
        releaseType: 'broadcast',
      }),
    );
  }

  async search(query: string, limit = 14): Promise<MediaItem[]> {
    const list = await this.searchNormalized(query, limit);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Kitsu',
        sourceUrl: `https://kitsu.io/anime/${n.externalIds.kitsu}`,
        isFree: false,
        releaseType: 'broadcast',
      }),
    );
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled || !nativeId) return null;
    const cacheKey = `kitsu:det:${nativeId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const res = await fetchWithResilience<KitsuSingleResponse>(
        this.id,
        `https://kitsu.io/api/edge/anime/${encodeURIComponent(nativeId)}`,
        { headers: KITSU_HEADERS },
      );
      if (!res.data) return null;
      const norm = this.mapNormalized(res.data);
      if (!norm) return null;
      const details = normalizedToMediaDetails(norm, {
        providerName: 'Kitsu',
        sourceUrl: `https://kitsu.io/anime/${nativeId}`,
        isFree: false,
        releaseType: 'broadcast',
      });
      return {
        ...details,
        totalEpisodes: res.data.attributes.episodeCount,
        durationMinutes: res.data.attributes.episodeLength,
        status: res.data.attributes.status,
      };
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, 'https://kitsu.io/api/edge/anime?page[limit]=1', { headers: KITSU_HEADERS });
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
