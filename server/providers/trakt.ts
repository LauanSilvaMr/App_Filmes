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

  private mapNormalized(obj: TraktMediaObj, type: 'movie' | 'series'): NormalizedTitle {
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
        this.traktFetch<TraktTrendingMovie[]>(`/movies/trending?extended=full&limit=${half}`),
        this.traktFetch<TraktTrendingShow[]>(`/shows/trending?extended=full&limit=${half}`),
      ]);
      const out: NormalizedTitle[] = [];
      if (movies.status === 'fulfilled') {
        for (const m of movies.value || []) out.push(this.mapNormalized(m.movie, 'movie'));
      }
      if (shows.status === 'fulfilled') {
        for (const s of shows.value || []) out.push(this.mapNormalized(s.show, 'series'));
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

  async getCalendar(days = 7): Promise<CalendarEvent[]> {
    if (!this.manifest.enabled || !this.getClientId()) return [];
    const today = new Date().toISOString().slice(0, 10);
    const cacheKey = `trakt:cal:${today}:${days}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const rows = await this.traktFetch<TraktCalendarEntry[]>(`/calendars/all/shows/${today}/${Math.min(14, days)}`);
      return (rows || []).slice(0, 40).map((r, idx) => ({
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
