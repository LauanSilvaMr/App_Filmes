import { z } from 'zod';
import type {
  CalendarEvent,
  ExternalIds,
  MediaItem,
  MediaType,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import {
  addProviderLog,
  fetchWithResilience,
  globalCache,
  SOURCE_TTL_SECONDS,
} from '../lib/cache.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

const SimklRawEntrySchema = z
  .object({
    title: z.string().optional(),
    name: z.string().optional(),
    genres: z.array(z.string()).optional(),
  })
  .passthrough();

interface SimklIds {
  simkl?: number | string;
  simkl_id?: number | string;
  imdb?: string;
  tmdb?: number | string;
  mal?: number | string;
  anilist?: number | string;
  tvdb?: number | string;
  slug?: string;
}

interface SimklRawEntry {
  title?: string;
  name?: string;
  year?: number | string;
  release_date?: string;
  date?: string;
  aired?: string;
  poster?: string;
  fanart?: string;
  type?: string;
  anime_type?: string;
  overview?: string;
  genres?: string[];
  rank?: number;
  ratings?: {
    simkl?: { rating?: number };
    imdb?: { rating?: number };
    mal?: { rating?: number };
  };
  episode?: {
    season?: number;
    episode?: number;
    name?: string;
    date?: string;
  };
  ids?: SimklIds;
  show?: SimklRawEntry;
  movie?: SimklRawEntry;
  anime?: SimklRawEntry;
  url?: string;
}

const SIMKL_USER_AGENT = 'LuminaPlay/2.0 (Legal Cinema & Releases Aggregator)';

function buildSimklPoster(poster?: string): string | undefined {
  if (!poster) return undefined;
  const clean = poster.trim();
  if (!clean) return undefined;
  if (clean.startsWith('http://') || clean.startsWith('https://')) return clean;
  return `https://simkl.in/posters/${clean.replace(/^\/+/, '')}_m.jpg`;
}

function buildSimklBackdrop(fanart?: string, poster?: string): string | undefined {
  if (fanart) {
    const clean = fanart.trim();
    if (clean.startsWith('http://') || clean.startsWith('https://')) return clean;
    return `https://simkl.in/fanart/${clean.replace(/^\/+/, '')}_medium.jpg`;
  }
  return buildSimklPoster(poster);
}

function computeCountdownDays(isoDate?: string): number | undefined {
  if (!isoDate) return undefined;
  const parsed = Date.parse(isoDate);
  if (!Number.isFinite(parsed)) return undefined;
  const diffDays = Math.ceil((parsed - Date.now()) / 86_400_000);
  return diffDays >= 0 && diffDays <= 365 ? diffDays : undefined;
}

function normalizeDateStr(raw?: string): string | undefined {
  if (!raw) return undefined;
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) return match[1];
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return undefined;
  return new Date(parsed).toISOString().slice(0, 10);
}

export class SimklProvider implements MediaProvider {
  public readonly id = 'simkl';
  private enabled = true;
  private priority = 88;
  private syncIntervalHours = 3;

  private get clientId(): string | undefined {
    const v = process.env.SIMKL_CLIENT_ID?.trim();
    return v && v.length > 4 ? v : undefined;
  }

  async initialize(): Promise<void> {
    addProviderLog(
      this.id,
      'info',
      this.clientId
        ? 'Simkl inicializado com SIMKL_CLIENT_ID + feeds públicos (data.simkl.in).'
        : 'Simkl inicializado via feeds públicos de calendário e tendências (data.simkl.in).',
    );
  }

  getManifest(): ProviderManifest {
    return {
      id: this.id,
      name: 'Simkl',
      description: 'Calendários públicos de cinema, séries e animes + ranking "Em alta no Simkl" (data.simkl.in).',
      version: '2.0.0',
      officialUrl: 'https://simkl.com',
      docsUrl: 'https://simkl.docs.apiary.io',
      categories: ['catalog', 'metadata', 'recommendation'],
      capabilities: ['trending', 'catalog', 'calendar'],
      authType: this.clientId ? 'api_key' : 'none',
      requiresKey: false,
      keyConfigured: Boolean(this.clientId),
      rateLimitPerMinute: 30,
      countries: ['GLOBAL', 'BR'],
      languages: ['en', 'pt-BR'],
      mediaTypes: ['movie', 'series', 'anime'],
      supportsDownload: false,
      supportsDirectPlay: false,
      supportsEmbed: false,
      hasAds: false,
      license: 'Simkl Public Feeds & API',
      attributionRequired: 'Dados de calendário e tendências por Simkl (simkl.com) — seção "Em alta no Simkl".',
      priority: this.priority,
      enabled: this.enabled,
      cacheTtlSeconds: SOURCE_TTL_SECONDS.simkl,
      syncIntervalHours: this.syncIntervalHours,
    };
  }

  getCapabilities(): ProviderCapability[] {
    return ['trending', 'catalog', 'calendar'];
  }

  updateConfig(patch: { enabled?: boolean; priority?: number; syncIntervalHours?: number }): void {
    if (typeof patch.enabled === 'boolean') this.enabled = patch.enabled;
    if (typeof patch.priority === 'number') this.priority = patch.priority;
    if (typeof patch.syncIntervalHours === 'number') this.syncIntervalHours = patch.syncIntervalHours;
  }

  private async fetchJson<T>(url: string, cacheKey: string, ttlSeconds = SOURCE_TTL_SECONDS.simkl): Promise<T> {
    const cached = globalCache.get<T>(cacheKey);
    if (cached) return cached;

    const target = new URL(url);
    target.searchParams.set('app-name', 'lumina-play');
    target.searchParams.set('app-version', '2.0.0');
    if (this.clientId) {
      target.searchParams.set('client_id', this.clientId);
    }

    const headers: Record<string, string> = {
      'User-Agent': SIMKL_USER_AGENT,
      Accept: 'application/json',
    };
    if (this.clientId) {
      headers['simkl-api-key'] = this.clientId;
    }

    const data = await fetchWithResilience<T>(this.id, target.toString(), { headers }, 10_000, 1);
    globalCache.set(cacheKey, data, ttlSeconds);
    return data;
  }

  private extractEntries(payload: unknown): SimklRawEntry[] {
    if (Array.isArray(payload)) return payload as SimklRawEntry[];
    if (!payload || typeof payload !== 'object') return [];
    const obj = payload as Record<string, unknown>;
    const collected: SimklRawEntry[] = [];
    for (const key of ['movies', 'tv', 'shows', 'anime', 'animes', 'items', 'data']) {
      if (Array.isArray(obj[key])) {
        collected.push(...(obj[key] as SimklRawEntry[]));
      }
    }
    if (collected.length > 0) return collected;
    // Some Simkl calendar endpoints map YYYY-MM-DD -> entry[]
    for (const [k, v] of Object.entries(obj)) {
      if (/^\d{4}-\d{2}-\d{2}/.test(k) && Array.isArray(v)) {
        for (const item of v as SimklRawEntry[]) {
          collected.push({ ...item, date: item.date || k });
        }
      }
    }
    return collected;
  }

  private mapEntry(raw: SimklRawEntry, defaultType: MediaType): MediaItem | null {
    if (!SimklRawEntrySchema.safeParse(raw).success) return null;
    const core = raw.movie || raw.show || raw.anime || raw;
    const title = (core.title || core.name || raw.title || raw.name || '').trim();
    if (!title) return null;
    const rawGenres = Array.isArray(core.genres) ? core.genres : Array.isArray(raw.genres) ? raw.genres : [];
    if (rawGenres.some((g) => /^(documentary|news|reality|talk[\s-]?show|sport)$/i.test(g.trim()))) {
      return null;
    }

    const ids: SimklIds = { ...(raw.ids || {}), ...(core.ids || {}) };
    const simklRawId = ids.simkl ?? ids.simkl_id ?? ids.slug;
    const rawType = (core.type || raw.type || '').toLowerCase();
    const mediaType: MediaType =
      rawType.includes('anime') || Boolean(core.anime_type)
        ? 'anime'
        : rawType.includes('movie')
          ? 'movie'
          : rawType.includes('show') || rawType.includes('tv') || rawType.includes('series')
            ? 'series'
            : defaultType;

    const releaseDate = normalizeDateStr(
      raw.release_date || core.release_date || raw.episode?.date || raw.date || core.date || raw.aired,
    );
    const parsedYear = Number(core.year || raw.year || releaseDate?.slice(0, 4));
    const year = Number.isFinite(parsedYear) && parsedYear > 1900 ? parsedYear : undefined;
    const countdownDays = computeCountdownDays(releaseDate);
    const isUpcoming = typeof countdownDays === 'number' && countdownDays > 0;

    const epSeason = raw.episode?.season;
    const epNum = raw.episode?.episode;
    const episodeBadge =
      typeof epSeason === 'number' && typeof epNum === 'number'
        ? `T${String(epSeason).padStart(2, '0')}E${String(epNum).padStart(2, '0')}`
        : undefined;

    const externalIds: ExternalIds = {};
    if (simklRawId) externalIds.simklId = String(simklRawId);
    if (ids.imdb && String(ids.imdb).startsWith('tt')) externalIds.imdbId = String(ids.imdb);
    if (ids.tmdb) externalIds.tmdbId = String(ids.tmdb);
    if (ids.mal) externalIds.malId = String(ids.mal);
    if (ids.anilist) externalIds.anilistId = String(ids.anilist);

    const simklRating = core.ratings?.simkl?.rating ?? raw.ratings?.simkl?.rating;
    const imdbRating = core.ratings?.imdb?.rating ?? raw.ratings?.imdb?.rating;
    const malRating = core.ratings?.mal?.rating ?? raw.ratings?.mal?.rating;
    const bestRating = imdbRating ?? simklRating ?? malRating;

    const stableKey = simklRawId
      ? String(simklRawId)
      : `${title.toLowerCase().replace(/[^a-z0-9]+/g, '_')}_${year || 'na'}`;

    const posterUrl = buildSimklPoster(core.poster || raw.poster);
    const backdropUrl = buildSimklBackdrop(core.fanart || raw.fanart, core.poster || raw.poster);
    const sourceUrl =
      core.url && core.url.startsWith('http')
        ? core.url
        : simklRawId
          ? `https://simkl.com/${mediaType === 'movie' ? 'movies' : mediaType === 'anime' ? 'anime' : 'tv'}/${simklRawId}`
          : 'https://simkl.com';

    return {
      id: `simkl:${mediaType}:${stableKey}`,
      providerId: this.id,
      providerName: 'Simkl',
      mediaType,
      contentKind: episodeBadge ? 'episode' : 'feature',
      title,
      originalTitle: title,
      synopsis:
        core.overview?.trim() ||
        (episodeBadge
          ? `Novo episódio ${episodeBadge}${raw.episode?.name ? ` (${raw.episode.name})` : ''} catalogado no calendário Simkl.`
          : `Título em destaque no calendário oficial do Simkl${releaseDate ? ` (${releaseDate})` : ''}.`),
      year,
      releaseDate,
      releaseType: isUpcoming ? 'upcoming' : mediaType === 'movie' ? 'theatrical' : 'broadcast',
      territory: 'GLOBAL',
      addedAt: new Date().toISOString(),
      isUpcoming,
      countdownDays,
      episodeBadge,
      rating: typeof bestRating === 'number' && bestRating > 0 ? Number(bestRating.toFixed(1)) : undefined,
      ratingSource: imdbRating ? 'IMDb (via Simkl)' : simklRating ? 'Simkl' : undefined,
      ratings: imdbRating ? { imdb: Number(imdbRating.toFixed(1)) } : undefined,
      genres: Array.isArray(core.genres) && core.genres.length > 0 ? core.genres : [mediaType === 'anime' ? 'Anime' : 'Lançamento'],
      languages: ['en'],
      posterUrl,
      backdropUrl,
      thumbnailUrl: posterUrl,
      hasAds: false,
      hasUnknownAds: false,
      isFree: false,
      isPlayable: false,
      availability: 'external_platform',
      externalIds,
      sourceUrl,
      provenance: ['Simkl'],
    };
  }

  async getTrendingToday(limit = 20): Promise<MediaItem[]> {
    if (!this.enabled) return [];
    const data = await this.fetchJson<unknown>(
      'https://data.simkl.in/discover/trending/today_100.json',
      'simkl:trending:today_100',
      SOURCE_TTL_SECONDS.simkl,
    );
    const entries = this.extractEntries(data);
    const items: MediaItem[] = [];
    for (const entry of entries) {
      const mapped = this.mapEntry(entry, 'series');
      if (mapped) items.push(mapped);
      if (items.length >= limit) break;
    }
    return items;
  }

  async getMovieReleasesCalendar(limit = 20): Promise<MediaItem[]> {
    if (!this.enabled) return [];
    const data = await this.fetchJson<unknown>(
      'https://data.simkl.in/calendar/movie_release.json',
      'simkl:calendar:movie_release',
      SOURCE_TTL_SECONDS.simkl,
    );
    const entries = this.extractEntries(data);
    const items: MediaItem[] = [];
    for (const entry of entries) {
      const mapped = this.mapEntry(entry, 'movie');
      if (mapped) items.push(mapped);
      if (items.length >= limit) break;
    }
    return items;
  }

  async getTvCalendar(limit = 20): Promise<MediaItem[]> {
    if (!this.enabled) return [];
    const data = await this.fetchJson<unknown>(
      'https://data.simkl.in/calendar/tv.json',
      'simkl:calendar:tv',
      SOURCE_TTL_SECONDS.simkl,
    );
    const entries = this.extractEntries(data);
    const items: MediaItem[] = [];
    for (const entry of entries) {
      const mapped = this.mapEntry(entry, 'series');
      if (mapped) items.push(mapped);
      if (items.length >= limit) break;
    }
    return items;
  }

  async getAnimeCalendar(limit = 20): Promise<MediaItem[]> {
    if (!this.enabled) return [];
    const data = await this.fetchJson<unknown>(
      'https://data.simkl.in/calendar/anime.json',
      'simkl:calendar:anime',
      SOURCE_TTL_SECONDS.simkl,
    );
    const entries = this.extractEntries(data);
    const items: MediaItem[] = [];
    for (const entry of entries) {
      const mapped = this.mapEntry(entry, 'anime');
      if (mapped) items.push(mapped);
      if (items.length >= limit) break;
    }
    return items;
  }

  async getTrending(limit = 20): Promise<MediaItem[]> {
    return this.getTrendingToday(limit);
  }

  async getCatalog(category = 'trending', limit = 20): Promise<MediaItem[]> {
    if (category === 'movies') return this.getMovieReleasesCalendar(limit);
    if (category === 'tv' || category === 'series') return this.getTvCalendar(limit);
    if (category === 'anime') return this.getAnimeCalendar(limit);
    return this.getTrendingToday(limit);
  }

  async getCalendar(): Promise<CalendarEvent[]> {
    if (!this.enabled) return [];
    const [moviesRes, tvRes, animeRes] = await Promise.allSettled([
      this.getMovieReleasesCalendar(14),
      this.getTvCalendar(14),
      this.getAnimeCalendar(14),
    ]);
    const combined = [
      ...(moviesRes.status === 'fulfilled' ? moviesRes.value : []),
      ...(tvRes.status === 'fulfilled' ? tvRes.value : []),
      ...(animeRes.status === 'fulfilled' ? animeRes.value : []),
    ];
    return combined
      .filter((item) => Boolean(item.releaseDate))
      .map((item) => ({
        id: `cal:${item.id}`,
        date: item.releaseDate!,
        title: item.title,
        subtitle: item.episodeBadge ? `Simkl • ${item.episodeBadge}` : `Simkl • ${item.mediaType === 'movie' ? 'Estreia' : 'Calendário'}`,
        mediaType: item.mediaType,
        mediaId: item.id,
        providerId: this.id,
        posterUrl: item.posterUrl,
        isFree: false,
        territory: 'GLOBAL',
      }));
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.enabled) return buildProviderHealth(this.getManifest());
    try {
      await this.getTrendingToday(3);
    } catch {
      // recorded by fetchJson
    }
    return buildProviderHealth(this.getManifest());
  }

  async disconnect(): Promise<void> {
    this.enabled = false;
  }
}
