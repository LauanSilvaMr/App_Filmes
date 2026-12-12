import { z } from 'zod';
import type {
  CalendarEvent,
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaItem } from './normalizedAdapter.ts';

const TraktMediaSchema = z.object({
  title: z.string(),
  year: z.number().nullable().optional(),
  ids: z.object({
    trakt: z.number().optional(),
    slug: z.string().optional(),
    imdb: z.string().nullable().optional(),
    tmdb: z.number().nullable().optional(),
    tvdb: z.number().nullable().optional(),
  }),
  overview: z.string().nullable().optional(),
  rating: z.number().nullable().optional(),
  genres: z.array(z.string()).optional(),
  language: z.string().nullable().optional(),
  country: z.string().nullable().optional(),
});

const TraktTrendingMovieArraySchema = z.array(z.object({ watchers: z.number().optional(), movie: TraktMediaSchema }));
const TraktTrendingShowArraySchema = z.array(z.object({ watchers: z.number().optional(), show: TraktMediaSchema }));
const TraktAnticipatedMovieArraySchema = z.array(z.object({ list_count: z.number().optional(), movie: TraktMediaSchema }));
const TraktAnticipatedShowArraySchema = z.array(z.object({ list_count: z.number().optional(), show: TraktMediaSchema }));
const TraktCalendarEntryArraySchema = z.array(
  z.object({
    first_aired: z.string(),
    episode: z.object({ season: z.number(), number: z.number(), title: z.string().nullable().optional() }),
    show: TraktMediaSchema,
  }),
);
const TraktMovieCalArraySchema = z.array(z.object({ released: z.string(), movie: TraktMediaSchema }));

function isNonFictionTrakt(genres?: string[]): boolean {
  return Boolean(genres?.some((g) => /^(documentary|news|reality|talk-show|sport|special-interest)$/i.test(g.trim())));
}

interface TraktIds {
  trakt?: number;
  slug?: string;
  imdb?: string;
  tmdb?: number;
  tvdb?: number;
}

interface TraktMediaObj {
  title: string;
  year?: number;
  ids: TraktIds;
  overview?: string;
  rating?: number;
  genres?: string[];
  language?: string;
  country?: string;
}

interface TraktTrendingMovie {
  watchers: number;
  movie: TraktMediaObj;
}

interface TraktTrendingShow {
  watchers: number;
  show: TraktMediaObj;
}

interface TraktCalendarEntry {
  first_aired: string;
  episode: { season: number; number: number; title?: string };
  show: TraktMediaObj;
}

export class TraktProvider implements MediaProvider {
  public readonly id = 'trakt';
  private manifest: ProviderManifest = {
    id: 'trakt',
    name: 'Trakt.tv',
    description: 'Tendências em tempo real de filmes e séries, calendário de episódios e atualizações via API v2 da Trakt (cache 1h). Ativa automaticamente com TRAKT_CLIENT_ID.',
    version: '2.0.0',
    officialUrl: 'https://trakt.tv',
    docsUrl: 'https://trakt.docs.apiary.io/',
    categories: ['catalog', 'metadata'],
    capabilities: ['trending', 'catalog', 'calendar'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.TRAKT_CLIENT_ID),
    rateLimitPerMinute: 90,
    countries: ['GLOBAL', 'BR'],
    languages: ['en', 'pt'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Trakt API v2 Terms (Atribuição obrigatória)',
    attributionRequired: 'Tendências e calendário de séries cortesia de Trakt (trakt.tv).',
    priority: 89,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.trakt, // 1h
    syncIntervalHours: 1,
  };

  private getClientId(): string {
    return (process.env.TRAKT_CLIENT_ID || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getClientId());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'Trakt.tv configurado e pronto (API v2).'
        : 'Trakt.tv em standby (defina TRAKT_CLIENT_ID no servidor para ativar).',
    );
  }

  getManifest(): ProviderManifest {
    this.manifest.keyConfigured = Boolean(this.getClientId());
    return { ...this.manifest };
  }

  updateConfig(patch: Partial<Pick<ProviderManifest, 'enabled' | 'priority' | 'syncIntervalHours'>>): void {
    this.manifest = { ...this.manifest, ...patch };
  }

  getCapabilities(): ProviderCapability[] {
    return [...this.manifest.capabilities];
  }

  private async traktFetch<T>(endpoint: string): Promise<T> {
    const clientId = this.getClientId();
    if (!clientId) throw new Error('TRAKT_CLIENT_ID não configurada');
    return fetchWithResilience<T>(this.id, `https://api.trakt.tv${endpoint}`, {
      headers: {
        'Content-Type': 'application/json',
        'trakt-api-version': '2',
        'trakt-api-key': clientId,
      },
    });
  }

  private mapNormalized(obj: TraktMediaObj, type: 'movie' | 'series'): NormalizedTitle | null {
    if (isNonFictionTrakt(obj.genres)) return null;
    const idKey = obj.ids.imdb || String(obj.ids.tmdb || obj.ids.trakt || obj.title);
    return {
      id: `trakt:${type}:${idKey}`,
      source: this.id,
      type,
      title: sanitizeText(obj.title, 160),
      originalTitle: sanitizeText(obj.title, 160),
      year: obj.year,
      overview: sanitizeText(obj.overview || 'Tendência em destaque no Trakt.tv.', 700),
      rating: typeof obj.rating === 'number' && obj.rating > 0 ? Number(obj.rating.toFixed(1)) : undefined,
      genres: (obj.genres || [type === 'series' ? 'Série' : 'Filme']).slice(0, 4),
      externalIds: {
        imdb: obj.ids.imdb,
        tmdb: obj.ids.tmdb ? String(obj.ids.tmdb) : undefined,
        trakt: obj.ids.trakt ? String(obj.ids.trakt) : undefined,
      },
      streams: [],
      country: obj.country?.toUpperCase(),
      languages: [obj.language || 'en'],
      updatedAt: new Date().toISOString(),
    };
  }

  async getTrendingNormalized(limit = 20): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled || !this.getClientId()) return [];
    const half = Math.max(4, Math.ceil(limit / 2));
    const cacheKey = `trakt:trending:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const [movies, shows] = await Promise.allSettled([
        this.traktFetch<unknown>(`/movies/trending?extended=full&limit=${half}`),
        this.traktFetch<unknown>(`/shows/trending?extended=full&limit=${half}`),
      ]);
      const out: NormalizedTitle[] = [];
      if (movies.status === 'fulfilled') {
        const parsed = TraktTrendingMovieArraySchema.safeParse(movies.value);
        if (parsed.success) {
          for (const m of parsed.data) {
            const norm = this.mapNormalized(m.movie as TraktMediaObj, 'movie');
            if (norm) out.push(norm);
          }
        }
      }
      if (shows.status === 'fulfilled') {
        const parsed = TraktTrendingShowArraySchema.safeParse(shows.value);
        if (parsed.success) {
          for (const s of parsed.data) {
            const norm = this.mapNormalized(s.show as TraktMediaObj, 'series');
            if (norm) out.push(norm);
          }
        }
      }
      getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, out.length);
      return out;
    });
  }

  async getTrending(limit = 20): Promise<MediaItem[]> {
    const list = await this.getTrendingNormalized(limit);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Trakt',
        sourceUrl: n.externalIds.imdb ? `https://trakt.tv/search/imdb/${n.externalIds.imdb}` : 'https://trakt.tv',
        isFree: false,
        releaseType: n.type === 'series' ? 'broadcast' : 'theatrical',
      }),
    );
  }

  /**
   * Mais aguardados (/movies/anticipated + /shows/anticipated).
   */
  async getAnticipated(limit = 20): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getClientId()) return [];
    const half = Math.max(4, Math.ceil(limit / 2));
    const cacheKey = `trakt:anticipated:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const [movies, shows] = await Promise.allSettled([
        this.traktFetch<unknown>(`/movies/anticipated?extended=full&limit=${half}`),
        this.traktFetch<unknown>(`/shows/anticipated?extended=full&limit=${half}`),
      ]);
      const items: MediaItem[] = [];
      if (movies.status === 'fulfilled') {
        const parsed = TraktAnticipatedMovieArraySchema.safeParse(movies.value);
        if (parsed.success) {
          for (const row of parsed.data) {
            const n = this.mapNormalized(row.movie as TraktMediaObj, 'movie');
            if (!n) continue;
            items.push(
              normalizedToMediaItem(n, {
                providerName: 'Trakt',
                sourceUrl: n.externalIds.imdb ? `https://trakt.tv/search/imdb/${n.externalIds.imdb}` : 'https://trakt.tv',
                isFree: false,
                releaseType: 'upcoming',
              }),
            );
          }
        }
      }
      if (shows.status === 'fulfilled') {
        const parsed = TraktAnticipatedShowArraySchema.safeParse(shows.value);
        if (parsed.success) {
          for (const row of parsed.data) {
            const n = this.mapNormalized(row.show as TraktMediaObj, 'series');
            if (!n) continue;
            items.push(
              normalizedToMediaItem(n, {
                providerName: 'Trakt',
                sourceUrl: n.externalIds.imdb ? `https://trakt.tv/search/imdb/${n.externalIds.imdb}` : 'https://trakt.tv',
                isFree: false,
                releaseType: 'upcoming',
              }),
            );
          }
        }
      }
      return items.slice(0, limit);
    });
  }

  /**
   * Calendário de estreias de filmes (/calendars/all/movies/{data}/{dias}).
   */
  async getUpcomingMoviesCalendar(days = 30, limit = 18): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getClientId()) return [];
    const today = new Date().toISOString().slice(0, 10);
    const cacheKey = `trakt:cal:movies:${today}:${days}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const raw = await this.traktFetch<unknown>(
        `/calendars/all/movies/${today}/${Math.min(31, days)}?extended=full`,
      );
      const parsed = TraktMovieCalArraySchema.safeParse(raw);
      if (!parsed.success) return [];
      const out: MediaItem[] = [];
      for (const r of parsed.data) {
        const n = this.mapNormalized(r.movie as TraktMediaObj, 'movie');
        if (!n) continue;
        n.releaseDates = { theatricalBR: r.released };
        out.push({
          ...normalizedToMediaItem(n, {
            providerName: 'Trakt',
            sourceUrl: n.externalIds.imdb ? `https://trakt.tv/search/imdb/${n.externalIds.imdb}` : 'https://trakt.tv',
            isFree: false,
            releaseType: 'upcoming',
          }),
          releaseDate: r.released,
          isUpcoming: true,
        });
        if (out.length >= limit) break;
      }
      return out;
    });
  }

  /**
   * Estreias de novas séries (/calendars/all/shows/new/{data}/{dias}).
   */
  async getNewSeriesPremieres(days = 14, limit = 18): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !this.getClientId()) return [];
    const today = new Date().toISOString().slice(0, 10);
    const cacheKey = `trakt:cal:shows_new:${today}:${days}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const raw = await this.traktFetch<unknown>(
        `/calendars/all/shows/new/${today}/${Math.min(31, days)}?extended=full`,
      );
      const parsed = TraktCalendarEntryArraySchema.safeParse(raw);
      if (!parsed.success) return [];
      const seen = new Set<string>();
      const out: MediaItem[] = [];
      for (const r of parsed.data) {
        const key = String(r.show.ids.trakt || r.show.title);
        if (seen.has(key)) continue;
        seen.add(key);
        const n = this.mapNormalized(r.show as TraktMediaObj, 'series');
        if (!n) continue;
        out.push({
          ...normalizedToMediaItem(n, {
            providerName: 'Trakt',
            sourceUrl: n.externalIds.imdb ? `https://trakt.tv/search/imdb/${n.externalIds.imdb}` : 'https://trakt.tv',
            isFree: false,
            releaseType: 'broadcast',
          }),
          releaseDate: r.first_aired.slice(0, 10),
          episodeBadge: `Estreia T${String(r.episode.season).padStart(2, '0')}E${String(r.episode.number).padStart(2, '0')}`,
        });
        if (out.length >= limit) break;
      }
      return out;
    });
  }

  async getCalendar(days = 7): Promise<CalendarEvent[]> {
    if (!this.manifest.enabled || !this.getClientId()) return [];
    const today = new Date().toISOString().slice(0, 10);
    const cacheKey = `trakt:cal:${today}:${days}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const raw = await this.traktFetch<unknown>(`/calendars/all/shows/${today}/${Math.min(14, days)}`);
      const parsed = TraktCalendarEntryArraySchema.safeParse(raw);
      if (!parsed.success) return [];
      return parsed.data
        .filter((r) => !isNonFictionTrakt(r.show.genres))
        .slice(0, 40)
        .map((r, idx) => ({
          id: `trakt-cal-${r.show.ids.trakt || idx}-${r.episode.season}-${r.episode.number}`,
          date: r.first_aired.slice(0, 10),
          time: r.first_aired.slice(11, 16),
          title: sanitizeText(r.show.title, 120),
          subtitle: `T${String(r.episode.season).padStart(2, '0')}E${String(r.episode.number).padStart(2, '0')} — ${sanitizeText(r.episode.title || 'Novo episódio', 80)}`,
          mediaType: 'series',
          mediaId: r.show.ids.imdb ? `cinemeta:series:${r.show.ids.imdb}` : `trakt:series:${r.show.ids.trakt}`,
          providerId: this.id,
          seasonNumber: r.episode.season,
          episodeNumber: r.episode.number,
        }));
    });
  }

  async getUpdatedShowIds(sinceDateIso?: string): Promise<number[]> {
    if (!this.manifest.enabled || !this.getClientId()) return [];
    const date = (sinceDateIso || new Date(Date.now() - 86400_000).toISOString().slice(0, 10)).slice(0, 10);
    const cacheKey = `trakt:updates:${date}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      return this.traktFetch<number[]>(`/shows/updates/id/${date}?limit=100`);
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getClientId());
    if (!this.manifest.enabled || !this.manifest.keyConfigured) return buildProviderHealth(this.manifest);
    try {
      await this.traktFetch('/movies/trending?limit=1');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
