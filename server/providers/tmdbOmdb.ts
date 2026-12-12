import { z } from 'zod';
import type {
  CastMember,
  MediaDetails,
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ReleaseDatesBR,
  TrailerItem,
  WatchProviderOffer,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

const TmdbWatchEntrySchema = z.object({
  provider_name: z.string(),
  logo_path: z.string().nullable().optional(),
  display_priority: z.number().optional(),
});

const TmdbItemSchema = z
  .object({
    id: z.number(),
    media_type: z.enum(['movie', 'tv', 'person']).optional(),
    title: z.string().optional(),
    name: z.string().optional(),
    original_title: z.string().optional(),
    original_name: z.string().optional(),
    overview: z.string().nullable().optional(),
    release_date: z.string().nullable().optional(),
    first_air_date: z.string().nullable().optional(),
    vote_average: z.number().nullable().optional(),
    poster_path: z.string().nullable().optional(),
    backdrop_path: z.string().nullable().optional(),
    original_language: z.string().nullable().optional(),
    genre_ids: z.array(z.number()).optional(),
    genres: z.array(z.object({ id: z.number(), name: z.string() })).optional(),
    runtime: z.number().nullable().optional(),
    episode_run_time: z.array(z.number()).optional(),
    status: z.string().nullable().optional(),
    number_of_seasons: z.number().nullable().optional(),
    number_of_episodes: z.number().nullable().optional(),
  })
  .passthrough();

const TmdbListSchema = z.object({
  results: z.array(TmdbItemSchema).optional(),
});

const TmdbWatchProvidersResponseSchema = z.object({
  results: z
    .record(
      z.string(),
      z.object({
        link: z.string().optional(),
        flatrate: z.array(TmdbWatchEntrySchema).optional(),
        free: z.array(TmdbWatchEntrySchema).optional(),
        ads: z.array(TmdbWatchEntrySchema).optional(),
        rent: z.array(TmdbWatchEntrySchema).optional(),
        buy: z.array(TmdbWatchEntrySchema).optional(),
      }),
    )
    .optional(),
});

interface TmdbItem {
  id: number;
  media_type?: 'movie' | 'tv' | 'person';
  title?: string;
  name?: string;
  original_title?: string;
  original_name?: string;
  overview?: string;
  release_date?: string;
  first_air_date?: string;
  vote_average?: number;
  poster_path?: string;
  backdrop_path?: string;
  original_language?: string;
  genre_ids?: number[];
  genres?: { id: number; name: string }[];
  runtime?: number;
  episode_run_time?: number[];
  status?: string;
  number_of_seasons?: number;
  number_of_episodes?: number;
  credits?: {
    cast?: { id: number; name: string; character?: string; profile_path?: string }[];
    crew?: { id: number; name: string; job?: string }[];
  };
  videos?: {
    results?: { id: string; key: string; name: string; site: string; type: string; iso_639_1?: string }[];
  };
  'watch/providers'?: {
    results?: {
      BR?: {
        link?: string;
        flatrate?: { provider_name: string; logo_path?: string; display_priority?: number }[];
        free?: { provider_name: string; logo_path?: string; display_priority?: number }[];
        ads?: { provider_name: string; logo_path?: string; display_priority?: number }[];
        rent?: { provider_name: string; logo_path?: string; display_priority?: number }[];
        buy?: { provider_name: string; logo_path?: string; display_priority?: number }[];
      };
    };
  };
  external_ids?: { imdb_id?: string };
}

const EXCLUDED_TMDB_GENRE_IDS = new Set([99, 10763, 10764, 10767]); // Documentary, News, Reality, Talk

const TMDB_GENRES: Record<number, string> = {
  28: 'Ação',
  12: 'Aventura',
  16: 'Animação',
  35: 'Comédia',
  80: 'Crime',
  18: 'Drama',
  10751: 'Família',
  14: 'Fantasia',
  37: 'Faroeste',
  10752: 'Guerra',
  10402: 'Musical',
  27: 'Terror',
  9648: 'Mistério',
  10749: 'Romance',
  878: 'Ficção científica',
  53: 'Suspense',
  10759: 'Ação',
  10762: 'Infantil',
  10765: 'Ficção científica',
  10768: 'Guerra',
};

export class TmdbProvider implements MediaProvider {
  public readonly id = 'tmdb';
  private imageBase = 'https://image.tmdb.org/t/p/';
  private manifest: ProviderManifest = {
    id: 'tmdb',
    name: 'TMDB (The Movie Database)',
    description: 'Metadados oficiais em pt-BR (região BR), pôsteres, backdrops, elenco, trailers e provedores oficiais de disponibilidade. Opcional via TMDB_API_KEY no servidor.',
    version: '3.0.0',
    officialUrl: 'https://www.themoviedb.org',
    docsUrl: 'https://developer.themoviedb.org/',
    categories: ['metadata', 'catalog', 'image', 'trailer', 'availability'],
    capabilities: ['search', 'discover', 'trending', 'catalog', 'details', 'trailers', 'images', 'availability'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.TMDB_API_KEY),
    rateLimitPerMinute: 240,
    countries: ['BR', 'GLOBAL'],
    languages: ['pt-BR', 'en-US'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'TMDB API Terms (Atribuição obrigatória, não fornece arquivos de vídeo)',
    attributionRequired: 'Este produto usa a API do TMDB, mas não é endossado ou certificado pelo TMDB.',
    priority: 92,
    enabled: true,
    cacheTtlSeconds: 1800,
    syncIntervalHours: 6,
  };

  private getApiKey(): string {
    return (process.env.TMDB_API_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    if (this.manifest.keyConfigured) {
      try {
        const cfg = await this.tmdbFetch<{ images?: { secure_base_url?: string } }>('/configuration');
        if (cfg.images?.secure_base_url) this.imageBase = cfg.images.secure_base_url;
        addProviderLog(this.id, 'info', 'TMDB configurado e pronto em pt-BR.');
      } catch {
        addProviderLog(this.id, 'warn', 'TMDB aguardando conexão válida.');
      }
    } else {
      addProviderLog(this.id, 'info', 'TMDB em standby (configure TMDB_API_KEY nas variáveis de ambiente para ativar metadados em pt-BR).');
    }
  }

  getManifest(): ProviderManifest {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    return { ...this.manifest };
  }

  updateConfig(patch: Partial<Pick<ProviderManifest, 'enabled' | 'priority' | 'syncIntervalHours'>>): void {
    this.manifest = { ...this.manifest, ...patch };
  }

  getCapabilities(): ProviderCapability[] {
    return [...this.manifest.capabilities];
  }

  private async tmdbFetch<T>(endpoint: string, params: Record<string, string> = {}): Promise<T> {
    const key = this.getApiKey();
    if (!key) throw new Error('TMDB_API_KEY não configurada');
    const qs = new URLSearchParams({ language: 'pt-BR', region: 'BR', ...params });
    const isBearer = key.length > 60;
    if (!isBearer) qs.set('api_key', key);

    return fetchWithResilience<T>(this.id, `https://api.themoviedb.org/3${endpoint}?${qs.toString()}`, {
      headers: isBearer ? { Authorization: `Bearer ${key}` } : undefined,
    });
  }

  private mapItem(item: TmdbItem, forcedType?: 'movie' | 'tv'): MediaItem | null {
    const type = forcedType || (item.media_type === 'tv' ? 'tv' : item.media_type === 'movie' ? 'movie' : item.first_air_date ? 'tv' : 'movie');
    if (item.media_type === 'person') return null;
    if (item.genre_ids?.some((id) => EXCLUDED_TMDB_GENRE_IDS.has(id))) return null;
    if (item.genres?.some((g) => EXCLUDED_TMDB_GENRE_IDS.has(g.id) || /document[aá]rio|documentary|reality|news|talk/i.test(g.name))) {
      return null;
    }
    const title = item.title || item.name;
    if (!title) return null;
    const date = item.release_date || item.first_air_date;
    const year = date ? parseInt(date.slice(0, 4), 10) : undefined;
    const genres = item.genres
      ? item.genres.map((g) => TMDB_GENRES[g.id] || g.name)
      : (item.genre_ids || []).map((id) => TMDB_GENRES[id]).filter(Boolean);

    const todayIso = new Date().toISOString().slice(0, 10);
    const isUpcoming = Boolean(date && date > todayIso);

    return {
      id: `tmdb:${type}:${item.id}`,
      providerId: this.id,
      providerName: 'TMDB',
      mediaType: type === 'tv' ? 'series' : 'movie',
      contentKind: 'feature',
      title: sanitizeText(title, 160),
      originalTitle: sanitizeText(item.original_title || item.original_name || title, 160),
      synopsis: sanitizeText(item.overview || 'Sinopse disponível via TMDB.', 900),
      year: year && year >= 1900 ? year : undefined,
      releaseDate: date,
      releaseType: isUpcoming ? 'upcoming' : type === 'tv' ? 'broadcast' : 'theatrical',
      territory: 'BR',
      isUpcoming,
      durationMinutes: item.runtime || item.episode_run_time?.[0],
      rating: typeof item.vote_average === 'number' && item.vote_average > 0 ? Number(item.vote_average.toFixed(1)) : undefined,
      ratingSource: item.vote_average ? 'TMDB' : undefined,
      genres: genres.length > 0 ? genres.slice(0, 4) : [type === 'tv' ? 'Série' : 'Filme'],
      languages: [item.original_language || 'pt'],
      hasPortugueseAudio: item.original_language === 'pt',
      posterUrl: item.poster_path ? `${this.imageBase}w500${item.poster_path}` : undefined,
      backdropUrl: item.backdrop_path ? `${this.imageBase}w1280${item.backdrop_path}` : undefined,
      thumbnailUrl: item.poster_path ? `${this.imageBase}w342${item.poster_path}` : undefined,
      hasAds: false,
      hasUnknownAds: true,
      isFree: false, // Never deduce free status from release date
      isPlayable: false, // TMDB never supplies video files
      availability: 'external_platform',
      externalIds: { tmdbId: String(item.id), imdbId: item.external_ids?.imdb_id },
      sourceUrl: `https://www.themoviedb.org/${type}/${item.id}`,
      provenance: ['TMDB'],
    };
  }

  async getTrendingMoviesDay(limit = 20, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:trending:movie:day:${limit}:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const raw = await this.tmdbFetch<unknown>('/trending/movie/day', { page: String(page) });
      const parsed = TmdbListSchema.safeParse(raw);
      if (!parsed.success) return [];
      return (parsed.data.results || [])
        .map((i) => this.mapItem(i as TmdbItem, 'movie'))
        .filter((x): x is MediaItem => x !== null)
        .slice(0, limit);
    });
  }

  async getTrendingTvDay(limit = 20, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:trending:tv:day:${limit}:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const raw = await this.tmdbFetch<unknown>('/trending/tv/day', { page: String(page) });
      const parsed = TmdbListSchema.safeParse(raw);
      if (!parsed.success) return [];
      return (parsed.data.results || [])
        .map((i) => this.mapItem(i as TmdbItem, 'tv'))
        .filter((x): x is MediaItem => x !== null)
        .slice(0, limit);
    });
  }

  async getTrending(limit = 20, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const half = Math.ceil(limit / 2);
    const [movies, tv] = await Promise.allSettled([
      this.getTrendingMoviesDay(half, page),
      this.getTrendingTvDay(half, page),
    ]);
    const items = [
      ...(movies.status === 'fulfilled' ? movies.value : []),
      ...(tv.status === 'fulfilled' ? tv.value : []),
    ].slice(0, limit);
    getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, items.length);
    return items;
  }

  async getNowPlayingBR(page = 1, limit = 20): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:now_playing:br:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/movie/now_playing', { page: String(page), region: 'BR' });
      return (data.results || [])
        .map((i) => this.mapItem(i, 'movie'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({
          ...m,
          releaseType: 'theatrical' as const,
          territory: 'BR',
          releaseDates: { ...(m.releaseDates || {}), theatricalBR: m.releaseDate },
        }))
        .slice(0, limit);
    });
  }

  async getUpcomingBR(page = 1, limit = 20): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:upcoming:br:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/movie/upcoming', { page: String(page), region: 'BR' });
      return (data.results || [])
        .map((i) => this.mapItem(i, 'movie'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({
          ...m,
          releaseType: 'upcoming' as const,
          isUpcoming: true,
          territory: 'BR',
          releaseDates: { ...(m.releaseDates || {}), theatricalBR: m.releaseDate },
        }))
        .slice(0, limit);
    });
  }

  /**
   * Chegou no digital / streaming no Brasil (with_release_type=4|5, region=BR, últimos 30 dias).
   */
  async getDigitalReleasesBR(limit = 20, daysWindow = 30): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const now = new Date();
    const lte = now.toISOString().slice(0, 10);
    const gte = new Date(now.getTime() - daysWindow * 86400_000).toISOString().slice(0, 10);
    const cacheKey = `tmdb:digital:br:${gte}:${lte}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const raw = await this.tmdbFetch<unknown>('/discover/movie', {
        region: 'BR',
        with_release_type: '4|5',
        'release_date.gte': gte,
        'release_date.lte': lte,
        without_genres: '99',
        sort_by: 'primary_release_date.desc',
      });
      const parsed = TmdbListSchema.safeParse(raw);
      if (!parsed.success) return [];
      return (parsed.data.results || [])
        .map((i) => this.mapItem(i as TmdbItem, 'movie'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({
          ...m,
          releaseType: 'digital' as const,
          territory: 'BR',
          releaseDates: { ...(m.releaseDates || {}), digitalBR: m.releaseDate, streamingBR: m.releaseDate },
        }))
        .slice(0, limit);
    });
  }

  async getNewSeriesDiscover(limit = 16, daysWindow = 30): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const now = new Date();
    const lte = now.toISOString().slice(0, 10);
    const gte = new Date(now.getTime() - daysWindow * 86400_000).toISOString().slice(0, 10);
    const cacheKey = `tmdb:new_series:${gte}:${lte}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const raw = await this.tmdbFetch<unknown>('/discover/tv', {
        'first_air_date.gte': gte,
        'first_air_date.lte': lte,
        without_genres: '99,10763,10764,10767',
        sort_by: 'popularity.desc',
      });
      const parsed = TmdbListSchema.safeParse(raw);
      if (!parsed.success) return [];
      return (parsed.data.results || [])
        .map((i) => this.mapItem(i as TmdbItem, 'tv'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({ ...m, releaseType: 'broadcast' as const }))
        .slice(0, limit);
    });
  }

  async getBrazilianCinema(limit = 16): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:brazilian_cinema:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const raw = await this.tmdbFetch<unknown>('/discover/movie', {
        with_origin_country: 'BR',
        without_genres: '99',
        sort_by: 'popularity.desc',
      });
      const parsed = TmdbListSchema.safeParse(raw);
      if (!parsed.success) return [];
      return (parsed.data.results || [])
        .map((i) => this.mapItem(i as TmdbItem, 'movie'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({ ...m, country: 'Brasil', territory: 'BR', hasPortugueseAudio: true }))
        .slice(0, limit);
    });
  }

  async getTvAiringToday(limit = 16): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:tv:airing_today:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/tv/airing_today', { page: '1' });
      return (data.results || [])
        .map((i) => this.mapItem(i, 'tv'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({ ...m, releaseType: 'broadcast' as const }))
        .slice(0, limit);
    });
  }

  async getTvOnTheAir(limit = 16): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:tv:on_the_air:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.tmdb_releases, async () => {
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/tv/on_the_air', { page: '1' });
      return (data.results || [])
        .map((i) => this.mapItem(i, 'tv'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({ ...m, releaseType: 'broadcast' as const }))
        .slice(0, limit);
    });
  }

  async getReleaseDatesBR(tmdbMovieId: string): Promise<ReleaseDatesBR | null> {
    if (!this.manifest.enabled || !this.getApiKey() || !tmdbMovieId) return null;
    const cacheKey = `tmdb:rel_dates:br:${tmdbMovieId}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.watch_providers, async () => {
      const data = await this.tmdbFetch<{
        results?: { iso_3166_1: string; release_dates: { type: number; release_date: string }[] }[];
      }>(`/movie/${encodeURIComponent(tmdbMovieId)}/release_dates`);
      const br = data.results?.find((r) => r.iso_3166_1 === 'BR')?.release_dates || [];
      const theatrical = br.find((d) => d.type === 3 || d.type === 2)?.release_date?.slice(0, 10);
      const digital = br.find((d) => d.type === 4)?.release_date?.slice(0, 10);
      const physical = br.find((d) => d.type === 5)?.release_date?.slice(0, 10);
      const tv = br.find((d) => d.type === 6)?.release_date?.slice(0, 10);
      if (!theatrical && !digital && !physical && !tv) return null;
      return {
        theatricalBR: theatrical,
        digitalBR: digital || physical,
        streamingBR: digital,
        tvBR: tv,
      };
    });
  }

  /**
   * Chamado sob demanda na página do título ou no job de 12h (nunca na grade).
   */
  async getWatchProvidersBR(type: 'movie' | 'tv', tmdbId: string): Promise<WatchProviderOffer[]> {
    if (!this.manifest.enabled || !this.getApiKey() || !tmdbId) return [];
    const cacheKey = `tmdb:wp:br:${type}:${tmdbId}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.watch_providers, async () => {
      const raw = await this.tmdbFetch<unknown>(`/${type}/${encodeURIComponent(tmdbId)}/watch/providers`);
      const parsed = TmdbWatchProvidersResponseSchema.safeParse(raw);
      if (!parsed.success) return [];
      const br = parsed.data.results?.BR;
      if (!br) return [];
      const mapList = (
        arr: { provider_name: string; logo_path?: string | null; display_priority?: number }[] | undefined,
        offerType: WatchProviderOffer['type'],
      ): WatchProviderOffer[] =>
        [...(arr || [])]
          .sort((a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999))
          .map((p) => ({
            name: p.provider_name,
            logo: p.logo_path ? `${this.imageBase}w92${p.logo_path}` : undefined,
            type: offerType,
            deeplink: br.link,
            region: 'BR',
            source: 'TMDB (JustWatch)',
          }));

      return [
        ...mapList(br.flatrate, 'flatrate'),
        ...mapList(br.free, 'free'),
        ...mapList(br.ads, 'ads'),
        ...mapList(br.rent, 'rent'),
        ...mapList(br.buy, 'buy'),
      ];
    });
  }

  async discoverRecent(
    type: 'movie' | 'tv',
    opts: { dateGte?: string; dateLte?: string; genreId?: string; page?: number; region?: string; limit?: number } = {},
  ): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const page = opts.page || 1;
    const region = opts.region || 'BR';
    const params: Record<string, string> = {
      page: String(page),
      region,
      without_genres: type === 'tv' ? '99,10763,10764,10767' : '99',
      sort_by: 'popularity.desc',
    };
    if (type === 'movie') {
      if (opts.dateGte) params['primary_release_date.gte'] = opts.dateGte;
      if (opts.dateLte) params['primary_release_date.lte'] = opts.dateLte;
    } else {
      if (opts.dateGte) params['first_air_date.gte'] = opts.dateGte;
      if (opts.dateLte) params['first_air_date.lte'] = opts.dateLte;
    }
    if (opts.genreId) params.with_genres = opts.genreId;

    const cacheKey = `tmdb:disc:${type}:${JSON.stringify(params)}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const raw = await this.tmdbFetch<unknown>(`/discover/${type}`, params);
      const parsed = TmdbListSchema.safeParse(raw);
      if (!parsed.success) return [];
      return (parsed.data.results || [])
        .map((i) => this.mapItem(i as TmdbItem, type))
        .filter((x): x is MediaItem => x !== null)
        .slice(0, opts.limit || 20);
    });
  }

  async search(query: string, limit = 14, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey() || !query.trim()) return [];
    const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/search/multi', {
      query: query.trim(),
      page: String(page),
    });
    return (data.results || []).map((i) => this.mapItem(i)).filter((x): x is MediaItem => x !== null).slice(0, limit);
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled || !this.getApiKey()) return null;
    const [type, id] = nativeId.split(':');
    if ((type !== 'movie' && type !== 'tv') || !id) return null;

    const append = type === 'movie'
      ? 'credits,videos,watch/providers,external_ids,release_dates'
      : 'credits,videos,watch/providers,external_ids';

    const item = await this.tmdbFetch<TmdbItem & { release_dates?: { results?: { iso_3166_1: string; release_dates: { type: number; release_date: string }[] }[] } }>(
      `/${type}/${encodeURIComponent(id)}`,
      { append_to_response: append },
    );
    const mapped = this.mapItem(item, type);
    if (!mapped) return null;

    // Distinguish Cinema (3), Digital (4), Físico (5), TV (6) for Brazil
    let brReleaseDate = mapped.releaseDate;
    let brReleaseType = mapped.releaseType;
    let releaseDates: ReleaseDatesBR | undefined;
    if (type === 'movie' && item.release_dates?.results) {
      const brEntry = item.release_dates.results.find((r) => r.iso_3166_1 === 'BR');
      const dates = brEntry?.release_dates || [];
      const digital = dates.find((d) => d.type === 4);
      const physical = dates.find((d) => d.type === 5);
      const theatrical = dates.find((d) => d.type === 3 || d.type === 2);
      const tv = dates.find((d) => d.type === 6);
      releaseDates = {
        theatricalBR: theatrical?.release_date?.slice(0, 10),
        digitalBR: digital?.release_date?.slice(0, 10) || physical?.release_date?.slice(0, 10),
        streamingBR: digital?.release_date?.slice(0, 10),
        tvBR: tv?.release_date?.slice(0, 10),
      };
      const chosen = theatrical || digital || tv;
      if (chosen) {
        brReleaseDate = chosen.release_date?.slice(0, 10) || brReleaseDate;
        brReleaseType = chosen.type === 4 ? 'digital' : chosen.type === 6 ? 'broadcast' : 'theatrical';
      }
    }

    const cast: CastMember[] = (item.credits?.cast || []).slice(0, 14).map((c) => ({
      id: `tmdb-p-${c.id}`,
      name: c.name,
      character: c.character,
      imageUrl: c.profile_path ? `${this.imageBase}w185${c.profile_path}` : undefined,
    }));

    const director = item.credits?.crew?.find((c) => c.job === 'Director')?.name;
    const trailers: TrailerItem[] = (item.videos?.results || [])
      .filter((v) => v.site === 'YouTube' && (v.type === 'Trailer' || v.type === 'Teaser'))
      .slice(0, 4)
      .map((v) => ({
        id: v.id,
        name: v.name,
        site: 'YouTube',
        embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(v.key)}`,
        watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(v.key)}`,
        language: v.iso_639_1,
      }));

    const br = item['watch/providers']?.results?.BR;
    const sortWp = <T extends { display_priority?: number }>(list?: T[]) =>
      [...(list || [])].sort((a, b) => (a.display_priority ?? 999) - (b.display_priority ?? 999));

    const watchProviders: WatchProviderOffer[] = [
      ...sortWp(br?.flatrate).map((p) => ({
        name: p.provider_name,
        logo: p.logo_path ? `${this.imageBase}w92${p.logo_path}` : undefined,
        type: 'flatrate' as const,
        deeplink: br?.link,
        region: 'BR',
        source: 'TMDB (JustWatch)',
      })),
      ...sortWp(br?.free).map((p) => ({
        name: p.provider_name,
        logo: p.logo_path ? `${this.imageBase}w92${p.logo_path}` : undefined,
        type: 'free' as const,
        deeplink: br?.link,
        region: 'BR',
        source: 'TMDB (JustWatch)',
      })),
      ...sortWp(br?.ads).map((p) => ({
        name: p.provider_name,
        logo: p.logo_path ? `${this.imageBase}w92${p.logo_path}` : undefined,
        type: 'ads' as const,
        deeplink: br?.link,
        region: 'BR',
        source: 'TMDB (JustWatch)',
      })),
      ...sortWp(br?.rent).map((p) => ({
        name: p.provider_name,
        logo: p.logo_path ? `${this.imageBase}w92${p.logo_path}` : undefined,
        type: 'rent' as const,
        deeplink: br?.link,
        region: 'BR',
        source: 'TMDB (JustWatch)',
      })),
      ...sortWp(br?.buy).map((p) => ({
        name: p.provider_name,
        logo: p.logo_path ? `${this.imageBase}w92${p.logo_path}` : undefined,
        type: 'buy' as const,
        deeplink: br?.link,
        region: 'BR',
        source: 'TMDB (JustWatch)',
      })),
    ];

    const externalWatchProviders = watchProviders.map((wp) => ({
      name: wp.name,
      type: wp.type === 'ads' ? ('free' as const) : wp.type,
      url: wp.deeplink,
    }));

    return {
      ...mapped,
      releaseDate: brReleaseDate,
      releaseDates,
      releaseType: brReleaseType,
      watchProviders: watchProviders.length > 0 ? watchProviders : undefined,
      hasTrailer: trailers.length > 0,
      director,
      status: item.status,
      totalSeasons: item.number_of_seasons,
      totalEpisodes: item.number_of_episodes,
      cast,
      trailers,
      sources: [],
      similar: [],
      externalWatchProviders: externalWatchProviders.length > 0 ? externalWatchProviders : undefined,
    };
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    if (!this.manifest.enabled || !this.manifest.keyConfigured) return buildProviderHealth(this.manifest);
    try {
      await this.tmdbFetch('/configuration');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}

export class OmdbProvider implements MediaProvider {
  public readonly id = 'omdb';
  private manifest: ProviderManifest = {
    id: 'omdb',
    name: 'OMDb API',
    description: 'Enriquecimento opcional de avaliações IMDb, prêmios, classificação indicativa e direção por IMDb ID. Não interrompe o sistema quando ausente.',
    version: '1.0.0',
    officialUrl: 'https://www.omdbapi.com',
    docsUrl: 'https://www.omdbapi.com/',
    categories: ['metadata'],
    capabilities: ['details'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.OMDB_API_KEY),
    rateLimitPerMinute: 30,
    countries: ['GLOBAL'],
    languages: ['en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'OMDb API Free/Patreon Tier',
    attributionRequired: 'Metadados complementares via OMDb API',
    priority: 65,
    enabled: true,
    cacheTtlSeconds: 86400,
    syncIntervalHours: 24,
  };

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(process.env.OMDB_API_KEY);
  }

  getManifest(): ProviderManifest {
    this.manifest.keyConfigured = Boolean(process.env.OMDB_API_KEY);
    return { ...this.manifest };
  }

  updateConfig(patch: Partial<Pick<ProviderManifest, 'enabled' | 'priority' | 'syncIntervalHours'>>): void {
    this.manifest = { ...this.manifest, ...patch };
  }

  getCapabilities(): ProviderCapability[] {
    return [...this.manifest.capabilities];
  }

  async enrichByImdbId(imdbId: string): Promise<{ imdbRating?: number; awards?: string; director?: string; rated?: string } | null> {
    const key = (process.env.OMDB_API_KEY || '').trim();
    if (!this.manifest.enabled || !key || !imdbId) return null;
    const cacheKey = `omdb:${imdbId}`;
    const cached = globalCache.get<{ imdbRating?: number; awards?: string; director?: string; rated?: string }>(cacheKey);
    if (cached) return cached;

    try {
      const data = await fetchWithResilience<{
        Response?: string;
        imdbRating?: string;
        Awards?: string;
        Director?: string;
        Rated?: string;
      }>(this.id, `https://www.omdbapi.com/?i=${encodeURIComponent(imdbId)}&apikey=${encodeURIComponent(key)}`);

      if (data.Response !== 'True') return null;
      const parsed = {
        imdbRating: data.imdbRating && data.imdbRating !== 'N/A' ? parseFloat(data.imdbRating) : undefined,
        awards: data.Awards && data.Awards !== 'N/A' ? data.Awards : undefined,
        director: data.Director && data.Director !== 'N/A' ? data.Director : undefined,
        rated: data.Rated && data.Rated !== 'N/A' ? data.Rated : undefined,
      };
      globalCache.set(cacheKey, parsed, this.manifest.cacheTtlSeconds);
      return parsed;
    } catch {
      return null;
    }
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(process.env.OMDB_API_KEY);
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
