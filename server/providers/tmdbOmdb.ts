import type {
  CastMember,
  MediaDetails,
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  TrailerItem,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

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
        flatrate?: { provider_name: string }[];
        free?: { provider_name: string }[];
        rent?: { provider_name: string }[];
      };
    };
  };
  external_ids?: { imdb_id?: string };
}

const TMDB_GENRES: Record<number, string> = {
  28: 'Ação e Aventura',
  12: 'Ação e Aventura',
  16: 'Animação',
  35: 'Comédia',
  80: 'Crime',
  99: 'Documentário',
  18: 'Drama',
  10751: 'Família',
  14: 'Fantasia',
  36: 'História',
  27: 'Terror',
  9648: 'Suspense',
  10749: 'Romance',
  878: 'Ficção Científica',
  53: 'Suspense',
  10759: 'Ação e Aventura',
  10765: 'Ficção Científica',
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
    const title = item.title || item.name;
    if (!title) return null;
    const date = item.release_date || item.first_air_date;
    const year = date ? parseInt(date.slice(0, 4), 10) : undefined;
    const genres = item.genres
      ? item.genres.map((g) => g.name)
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

  async getTrending(limit = 20, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:trending:${limit}:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/trending/all/week', { page: String(page) });
      const items = (data.results || []).map((i) => this.mapItem(i)).filter((x): x is MediaItem => x !== null).slice(0, limit);
      getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, items.length);
      return items;
    });
  }

  async getNowPlayingBR(page = 1, limit = 20): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:now_playing:br:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/movie/now_playing', { page: String(page), region: 'BR' });
      return (data.results || [])
        .map((i) => this.mapItem(i, 'movie'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({ ...m, releaseType: 'theatrical' as const, territory: 'BR' }))
        .slice(0, limit);
    });
  }

  async getUpcomingBR(page = 1, limit = 20): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getApiKey()) return [];
    const cacheKey = `tmdb:upcoming:br:p${page}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>('/movie/upcoming', { page: String(page), region: 'BR' });
      return (data.results || [])
        .map((i) => this.mapItem(i, 'movie'))
        .filter((x): x is MediaItem => x !== null)
        .map((m) => ({ ...m, releaseType: 'upcoming' as const, isUpcoming: true, territory: 'BR' }))
        .slice(0, limit);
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
      const data = await this.tmdbFetch<{ results?: TmdbItem[] }>(`/discover/${type}`, params);
      return (data.results || [])
        .map((i) => this.mapItem(i, type))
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

    // Distinguish Cinema (3), Digital (4), TV (6) for Brazil
    let brReleaseDate = mapped.releaseDate;
    let brReleaseType = mapped.releaseType;
    if (type === 'movie' && item.release_dates?.results) {
      const brEntry = item.release_dates.results.find((r) => r.iso_3166_1 === 'BR');
      const dates = brEntry?.release_dates || [];
      const digital = dates.find((d) => d.type === 4);
      const theatrical = dates.find((d) => d.type === 3 || d.type === 2);
      const tv = dates.find((d) => d.type === 6);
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
    const externalWatchProviders = [
      ...(br?.free || []).map((p) => ({ name: p.provider_name, type: 'free' as const, url: br?.link })),
      ...(br?.flatrate || []).map((p) => ({ name: p.provider_name, type: 'flatrate' as const, url: br?.link })),
      ...(br?.rent || []).map((p) => ({ name: p.provider_name, type: 'rent' as const, url: br?.link })),
    ];

    return {
      ...mapped,
      releaseDate: brReleaseDate,
      releaseType: brReleaseType,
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
