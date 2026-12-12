import type {
  CastMember,
  EpisodeItem,
  MediaDetails,
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  SeasonItem,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaDetails, normalizedToMediaItem } from './normalizedAdapter.ts';

interface CinemetaItem {
  id: string; // IMDb ID e.g. tt0111161
  imdb_id?: string;
  type: 'movie' | 'series';
  name: string;
  releaseInfo?: string;
  year?: string;
  poster?: string;
  background?: string;
  logo?: string;
  description?: string;
  imdbRating?: string;
  genres?: string[];
  runtime?: string;
  director?: string[];
  cast?: string[];
  awards?: string;
  trailers?: { source?: string; type?: string }[];
  videos?: {
    id: string;
    name?: string;
    title?: string;
    season?: number;
    episode?: number;
    released?: string;
    overview?: string;
    thumbnail?: string;
  }[];
}

interface CinemetaCatalogResponse {
  metas?: CinemetaItem[];
}

interface CinemetaMetaResponse {
  meta?: CinemetaItem;
}

const CINEMETA_BASE = 'https://v3-cinemeta.strem.io';

export class CinemetaProvider implements MediaProvider {
  public readonly id = 'cinemeta';
  private manifest: ProviderManifest = {
    id: 'cinemeta',
    name: 'Cinemeta (Stremio)',
    description: 'Catálogo aberto de filmes e séries populares indexados por IMDb ID com metadados, trailers YouTube e guia de episódios.',
    version: '3.0.0',
    officialUrl: 'https://v3-cinemeta.strem.io',
    docsUrl: 'https://github.com/Stremio/stremio-addon-sdk',
    categories: ['catalog', 'metadata', 'trailer', 'image'],
    capabilities: ['trending', 'catalog', 'details', 'seasons', 'episodes', 'trailers'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'BR'],
    languages: ['en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Stremio Cinemeta Public Metadata Addon',
    attributionRequired: 'Metadados públicos fornecidos por Cinemeta (Stremio)',
    priority: 85,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.cinemeta, // 6h
    syncIntervalHours: 6,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Cinemeta (Stremio) inicializado (cache 6h).');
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

  private mapNormalized(item: CinemetaItem, forcedType?: 'movie' | 'series'): NormalizedTitle | null {
    const imdb = item.imdb_id || item.id;
    if (!imdb || !item.name) return null;
    if (
      Array.isArray(item.genres) &&
      item.genres.some((g) => /^(documentary|news|reality-tv|talk-show|game-show|sport)$/i.test(g.trim()))
    ) {
      return null;
    }
    const type = forcedType || (item.type === 'series' ? 'series' : 'movie');
    const yearMatch = (item.releaseInfo || item.year || '').match(/\b(19\d{2}|20\d{2})\b/);
    const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
    const ratingNum = item.imdbRating ? parseFloat(item.imdbRating) : undefined;
    const ytTrailer = item.trailers?.find((t) => t.source && /^[A-Za-z0-9_-]{6,15}$/.test(t.source));

    return {
      id: `cinemeta:${type}:${imdb}`,
      source: this.id,
      type,
      title: sanitizeText(item.name, 160),
      originalTitle: sanitizeText(item.name, 160),
      year,
      overview: sanitizeText(item.description || 'Título popular indexado via Cinemeta.', 800),
      poster: item.poster,
      backdrop: item.background || item.poster,
      logo: item.logo,
      rating: ratingNum && Number.isFinite(ratingNum) && ratingNum > 0 ? Number(ratingNum.toFixed(1)) : undefined,
      genres: (item.genres || [type === 'series' ? 'Série' : 'Filme']).slice(0, 4),
      externalIds: { imdb },
      streams: [],
      trailer: ytTrailer?.source
        ? {
            site: 'YouTube',
            videoId: ytTrailer.source,
            embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(ytTrailer.source)}`,
            watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(ytTrailer.source)}`,
            title: `Trailer Oficial — ${sanitizeText(item.name, 80)}`,
          }
        : undefined,
      languages: ['en'],
      updatedAt: new Date().toISOString(),
    };
  }

  async getTopNormalized(type: 'movie' | 'series', limit = 24, skip = 0): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled) return [];
    const cacheKey = `cinemeta:top:${type}:s${skip}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const pathSuffix = skip > 0 ? `/catalog/${type}/top/skip=${skip}.json` : `/catalog/${type}/top.json`;
      const data = await fetchWithResilience<CinemetaCatalogResponse>(this.id, `${CINEMETA_BASE}${pathSuffix}`);
      const list = (data.metas || [])
        .map((m) => this.mapNormalized(m, type))
        .filter((x): x is NormalizedTitle => x !== null)
        .slice(0, limit);
      getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, list.length);
      return list;
    });
  }

  async getTopCatalog(type: 'movie' | 'series', limit = 24, page = 1): Promise<MediaItem[]> {
    const skip = Math.max(0, (page - 1) * 40);
    const list = await this.getTopNormalized(type, limit, skip);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Cinemeta',
        sourceUrl: n.externalIds.imdb ? `https://www.imdb.com/title/${n.externalIds.imdb}/` : undefined,
        isFree: false,
        releaseType: type === 'series' ? 'broadcast' : 'theatrical',
      }),
    );
  }

  async getTrending(limit = 24): Promise<MediaItem[]> {
    const [movies, series] = await Promise.allSettled([
      this.getTopCatalog('movie', Math.ceil(limit / 2), 1),
      this.getTopCatalog('series', Math.floor(limit / 2), 1),
    ]);
    return [
      ...(movies.status === 'fulfilled' ? movies.value : []),
      ...(series.status === 'fulfilled' ? series.value : []),
    ];
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled || !nativeId) return null;
    const [rawType, imdbId] = nativeId.includes(':') ? nativeId.split(':') : ['movie', nativeId];
    const type: 'movie' | 'series' = rawType === 'series' ? 'series' : 'movie';
    if (!imdbId) return null;

    const cacheKey = `cinemeta:meta:${type}:${imdbId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const res = await fetchWithResilience<CinemetaMetaResponse>(
        this.id,
        `${CINEMETA_BASE}/meta/${type}/${encodeURIComponent(imdbId)}.json`,
      );
      if (!res.meta) return null;
      const norm = this.mapNormalized(res.meta, type);
      if (!norm) return null;

      const cast: CastMember[] = (res.meta.cast || []).slice(0, 12).map((name, idx) => ({
        id: `cm-cast-${idx}`,
        name,
      }));

      let seasons: SeasonItem[] | undefined;
      if (type === 'series' && Array.isArray(res.meta.videos) && res.meta.videos.length > 0) {
        const grouped = new Map<number, EpisodeItem[]>();
        for (const ep of res.meta.videos) {
          const sNum = ep.season ?? 1;
          if (sNum <= 0) continue;
          const arr = grouped.get(sNum) || [];
          arr.push({
            id: `cinemeta-ep:${imdbId}:${sNum}:${ep.episode ?? arr.length + 1}`,
            seasonNumber: sNum,
            episodeNumber: ep.episode ?? arr.length + 1,
            title: sanitizeText(ep.name || ep.title || `Episódio ${ep.episode ?? arr.length + 1}`, 120),
            synopsis: sanitizeText(ep.overview || 'Sinopse via Cinemeta.', 320),
            airDate: ep.released?.slice(0, 10),
            thumbnailUrl: ep.thumbnail,
            isPlayable: false,
            availability: 'external_platform',
          });
          grouped.set(sNum, arr);
        }
        seasons = Array.from(grouped.entries())
          .sort((a, b) => a[0] - b[0])
          .map(([sNum, eps]) => ({
            id: `cm-s-${imdbId}-${sNum}`,
            seasonNumber: sNum,
            name: `Temporada ${sNum}`,
            episodeCount: eps.length,
            episodes: eps.sort((a, b) => a.episodeNumber - b.episodeNumber),
          }));
      }

      const runtimeMatch = (res.meta.runtime || '').match(/(\d+)/);
      const det = normalizedToMediaDetails(norm, {
        providerName: 'Cinemeta',
        sourceUrl: `https://www.imdb.com/title/${encodeURIComponent(imdbId)}/`,
        isFree: false,
        director: res.meta.director?.[0],
        awards: res.meta.awards,
        releaseType: type === 'series' ? 'broadcast' : 'theatrical',
      });

      return {
        ...det,
        durationMinutes: runtimeMatch ? parseInt(runtimeMatch[1], 10) : undefined,
        cast,
        seasons,
        totalSeasons: seasons?.length,
        totalEpisodes: seasons?.reduce((acc, s) => acc + s.episodeCount, 0),
      };
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, `${CINEMETA_BASE}/manifest.json`, {}, 7000);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
