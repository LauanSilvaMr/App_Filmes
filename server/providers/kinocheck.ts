import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  TrailerItem,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaDetails, normalizedToMediaItem } from './normalizedAdapter.ts';

interface KinoCheckVideoItem {
  id?: string;
  youtube_video_id?: string;
  youtube_url?: string;
  embed_url?: string;
  watch_url?: string;
  canonical_url?: string;
  youtube_thumbnail?: string;
  title?: string;
  movie_title?: string;
  original_title?: string;
  release_year?: number;
  description?: string;
  categories?: string[];
  genres?: string[];
  language?: string;
  published?: string;
  published_at?: string;
  views?: number;
  entities?: {
    movie_url?: string;
    imdb_id?: string;
    tmdb_id?: number | string;
  };
  resource?: {
    id?: string;
    tmdb_id?: number | string;
    imdb_id?: string;
    title?: string;
    type?: string;
    release_date?: string;
  };
}

function extractYoutubeId(v: KinoCheckVideoItem): string | null {
  if (v.youtube_video_id && /^[A-Za-z0-9_-]{6,20}$/.test(v.youtube_video_id.trim())) {
    return v.youtube_video_id.trim();
  }
  const candidates = [v.embed_url, v.youtube_url].filter((s): s is string => typeof s === 'string');
  for (const raw of candidates) {
    const mEmbed = raw.match(/youtube(?:-nocookie)?\.com\/embed\/([A-Za-z0-9_-]{6,20})/i);
    if (mEmbed?.[1]) return mEmbed[1];
    const mWatch = raw.match(/[?&]v=([A-Za-z0-9_-]{6,20})/i);
    if (mWatch?.[1]) return mWatch[1];
    const mShort = raw.match(/youtu\.be\/([A-Za-z0-9_-]{6,20})/i);
    if (mShort?.[1]) return mShort[1];
  }
  return null;
}

interface KinoCheckApiResponse {
  id?: string;
  tmdb_id?: number | string;
  imdb_id?: string;
  title?: string;
  trailer?: KinoCheckVideoItem;
  videos?: KinoCheckVideoItem[];
}

export class KinoCheckProvider implements MediaProvider {
  public readonly id = 'kinocheck';
  private manifest: ProviderManifest = {
    id: 'kinocheck',
    name: 'KinoCheck (Trailers Oficiais)',
    description: 'Feed público de trailers recentes tocados exclusivamente pelo player oficial do YouTube (cache 6h). Com KINOCHECK_API_KEY busca trailers oficiais por TMDB ID.',
    version: '1.0.0',
    officialUrl: 'https://kinocheck.com',
    docsUrl: 'https://api.kinocheck.com/',
    categories: ['trailer', 'catalog'],
    capabilities: ['trending', 'catalog', 'details', 'trailers'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 45,
    countries: ['GLOBAL', 'BR'],
    languages: ['en', 'pt', 'de'],
    mediaTypes: ['trailer', 'movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: true,
    hasAds: false,
    license: 'KinoCheck Public Feed / Official YouTube Embed',
    attributionRequired: 'Trailers oficiais fornecidos por KinoCheck (kinocheck.com) via YouTube Player',
    priority: 84,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.kinocheck, // 6h
    syncIntervalHours: 6,
  };

  private getApiKey(): string {
    return (process.env.KINOCHECK_API_KEY || '').trim();
  }

  hasApiKey(): boolean {
    return Boolean(this.getApiKey());
  }

  async initialize(): Promise<void> {
    addProviderLog(
      this.id,
      'info',
      this.hasApiKey()
        ? 'KinoCheck inicializado (feed público + API por TMDB ID ativa).'
        : 'KinoCheck inicializado (feed público ativo; KINOCHECK_API_KEY opcional em standby).',
    );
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

  private mapNormalized(v: KinoCheckVideoItem): NormalizedTitle | null {
    const ytId = extractYoutubeId(v);
    if (!ytId) return null;
    const title = v.movie_title || v.resource?.title || v.title;
    if (!title) return null;
    const dateStr = v.resource?.release_date || v.published_at || v.published;
    const year =
      typeof v.release_year === 'number' && v.release_year >= 1950
        ? v.release_year
        : dateStr
          ? parseInt(dateStr.slice(0, 4), 10)
          : undefined;
    const thumb = v.youtube_thumbnail || `https://i.ytimg.com/vi/${encodeURIComponent(ytId)}/hqdefault.jpg`;
    const embedUrl = `https://www.youtube.com/embed/${encodeURIComponent(ytId)}?rel=0`;
    const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(ytId)}`;
    const imdbId = v.entities?.imdb_id || v.resource?.imdb_id;
    const tmdbId = v.entities?.tmdb_id ?? v.resource?.tmdb_id;

    return {
      id: `kinocheck:${ytId}`,
      source: this.id,
      type: 'trailer',
      title: sanitizeText(title, 150),
      originalTitle: sanitizeText(v.original_title || v.title || title, 150),
      year: year && year >= 1950 ? year : undefined,
      overview: sanitizeText(
        v.description
          ? v.description.split('\n')[0]
          : `Trailer oficial (${v.title || title}) via KinoCheck — reproduzido exclusivamente pelo player oficial do YouTube.`,
        450,
      ),
      poster: thumb,
      backdrop: thumb,
      genres: (v.genres || v.categories || ['Trailer Oficial']).slice(0, 4),
      externalIds: {
        imdb: imdbId,
        tmdb: tmdbId ? String(tmdbId) : undefined,
      },
      streams: [
        {
          url: embedUrl,
          format: 'embed',
          quality: 'YouTube HD',
          subtitles: [],
        },
      ],
      trailer: {
        site: 'YouTube',
        videoId: ytId,
        embedUrl,
        watchUrl,
        title: sanitizeText(v.title || title, 130),
      },
      languages: [v.language || 'en'],
      updatedAt: new Date().toISOString(),
    };
  }

  async getLatestTrailersNormalized(limit = 20): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled) return [];
    const cacheKey = `kinocheck:latest:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const raw = await fetchWithResilience<unknown>(this.id, 'https://kinocheck.com/ai/trailers/latest.json', {}, 11000);
      let listRaw: KinoCheckVideoItem[] = [];
      if (Array.isArray(raw)) {
        listRaw = raw as KinoCheckVideoItem[];
      } else if (raw && typeof raw === 'object') {
        const obj = raw as Record<string, unknown>;
        if (Array.isArray(obj.items)) {
          listRaw = obj.items as KinoCheckVideoItem[];
        } else if (Array.isArray(obj.trailers)) {
          listRaw = obj.trailers as KinoCheckVideoItem[];
        } else {
          listRaw = Object.values(obj).filter(
            (x) =>
              x &&
              typeof x === 'object' &&
              ('youtube_video_id' in (x as object) || 'youtube_url' in (x as object) || 'embed_url' in (x as object)),
          ) as KinoCheckVideoItem[];
        }
      }

      const out = listRaw
        .map((v) => this.mapNormalized(v))
        .filter((x): x is NormalizedTitle => x !== null)
        .slice(0, limit);

      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, out.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, out.length);
      return out;
    });
  }

  async getLatestTrailers(limit = 20): Promise<MediaItem[]> {
    const list = await this.getLatestTrailersNormalized(limit);
    return list.map((n) => {
      const license: LicenseInfo = {
        name: 'YouTube Official Embed (KinoCheck)',
        url: 'https://kinocheck.com',
        attribution: 'KinoCheck via YouTube Official Player',
        sourceUrl: n.trailer?.watchUrl,
        allowsDirectPlay: false,
        allowsDownload: false,
        hasAds: false,
        verified: true,
      };
      return normalizedToMediaItem(n, {
        providerName: 'KinoCheck',
        license,
        sourceUrl: n.trailer?.watchUrl,
        isFree: true,
        hasAds: false,
        releaseType: 'digital',
      });
    });
  }

  async getCatalog(_category = 'latest', limit = 20): Promise<MediaItem[]> {
    return this.getLatestTrailers(limit);
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled || !nativeId) return null;
    const latest = await this.getLatestTrailersNormalized(40).catch(() => [] as NormalizedTitle[]);
    const found = latest.find((n) => n.id === `kinocheck:${nativeId}` || n.trailer?.videoId === nativeId);
    const norm: NormalizedTitle = found || {
      id: `kinocheck:${nativeId}`,
      source: this.id,
      type: 'trailer',
      title: 'Trailer Oficial KinoCheck',
      originalTitle: 'Trailer Oficial KinoCheck',
      overview: 'Trailer oficial reproduzido exclusivamente pelo player oficial do YouTube via KinoCheck.',
      poster: `https://i.ytimg.com/vi/${encodeURIComponent(nativeId)}/hqdefault.jpg`,
      backdrop: `https://i.ytimg.com/vi/${encodeURIComponent(nativeId)}/hqdefault.jpg`,
      genres: ['Trailer Oficial'],
      externalIds: {},
      streams: [
        {
          url: `https://www.youtube.com/embed/${encodeURIComponent(nativeId)}?rel=0`,
          format: 'embed',
          quality: 'YouTube HD',
          subtitles: [],
        },
      ],
      trailer: {
        site: 'YouTube',
        videoId: nativeId,
        embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(nativeId)}?rel=0`,
        watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(nativeId)}`,
        title: 'Trailer Oficial',
      },
      updatedAt: new Date().toISOString(),
    };

    return normalizedToMediaDetails(norm, {
      providerName: 'KinoCheck',
      sourceUrl: norm.trailer?.watchUrl,
      isFree: true,
      hasAds: false,
      origin: 'official_channel',
    });
  }

  /**
   * Optional keyed endpoint: Official trailer lookup by TMDB ID (standby unless KINOCHECK_API_KEY is configured)
   */
  async getTrailerByTmdbId(tmdbId: string, mediaType: 'movie' | 'series' = 'movie'): Promise<TrailerItem[]> {
    const key = this.getApiKey();
    if (!this.manifest.enabled || !key || !tmdbId) return [];
    const endpoint = mediaType === 'series' ? 'shows' : 'movies';
    const cacheKey = `kinocheck:tmdb:${endpoint}:${tmdbId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://api.kinocheck.com/${endpoint}?tmdb_id=${encodeURIComponent(tmdbId)}&language=pt`;
      const data = await fetchWithResilience<KinoCheckApiResponse>(this.id, url, {
        headers: {
          'X-Api-Key': key,
          'X-Api-Host': 'api.kinocheck.com',
          Accept: 'application/json',
        },
      });
      const videos: KinoCheckVideoItem[] = [];
      if (data.trailer) videos.push(data.trailer);
      if (Array.isArray(data.videos)) videos.push(...data.videos);
      const seen = new Set<string>();
      const trailers: TrailerItem[] = [];
      for (const v of videos) {
        const yt = v.youtube_video_id?.trim();
        if (!yt || seen.has(yt)) continue;
        seen.add(yt);
        trailers.push({
          id: `kc-${yt}`,
          name: sanitizeText(v.title || 'Trailer Oficial (KinoCheck)', 120),
          site: 'YouTube',
          embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(yt)}?rel=0`,
          watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(yt)}`,
          language: v.language || 'pt',
        });
      }
      return trailers.slice(0, 4);
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await this.getLatestTrailersNormalized(4);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
