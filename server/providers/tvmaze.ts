import type {
  CalendarEvent,
  CastMember,
  EpisodeItem,
  MediaDetails,
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  SeasonItem,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

interface TvMazeShow {
  id: number;
  url?: string;
  name: string;
  type?: string;
  language?: string;
  genres?: string[];
  status?: string;
  runtime?: number;
  averageRuntime?: number;
  premiered?: string;
  rating?: { average?: number | null };
  network?: { name?: string; country?: { name?: string; code?: string } };
  webChannel?: { name?: string; country?: { name?: string; code?: string } };
  externals?: { tvrage?: number; thetvdb?: number; imdb?: string };
  image?: { medium?: string; original?: string };
  summary?: string;
}

interface TvMazeSeason {
  id: number;
  number: number;
  name?: string;
  episodeOrder?: number;
  premiereDate?: string;
  image?: { medium?: string; original?: string };
}

interface TvMazeEpisode {
  id: number;
  name: string;
  season: number;
  number: number;
  airdate?: string;
  airtime?: string;
  runtime?: number;
  rating?: { average?: number | null };
  image?: { medium?: string; original?: string };
  summary?: string;
}

interface TvMazeCast {
  person: { id: number; name: string; image?: { medium?: string; original?: string } };
  character: { id: number; name: string };
}

interface TvMazeScheduleItem {
  id: number;
  name: string;
  season: number;
  number: number;
  airdate: string;
  airtime?: string;
  show: TvMazeShow;
}

const GENRE_PT: Record<string, string> = {
  Drama: 'Drama',
  Comedy: 'Comédia',
  Action: 'Ação',
  Adventure: 'Aventura',
  Thriller: 'Suspense',
  Horror: 'Terror',
  'Science-Fiction': 'Ficção científica',
  Fantasy: 'Fantasia',
  Crime: 'Crime',
  Mystery: 'Mistério',
  Romance: 'Romance',
  Anime: 'Anime',
  Family: 'Família',
  War: 'Guerra',
  Western: 'Faroeste',
  Music: 'Musical',
  Children: 'Infantil',
};

const EXCLUDED_SHOW_TYPES = new Set(['documentary', 'news', 'talk show', 'reality', 'game show', 'sports', 'panel show', 'variety']);

function isFictionShow(show: TvMazeShow): boolean {
  const showType = (show.type || '').toLowerCase();
  if (showType && EXCLUDED_SHOW_TYPES.has(showType)) return false;
  const genres = show.genres || [];
  if (genres.some((g) => /documentary|news|reality|talk\s*show|sports/i.test(g))) return false;
  return true;
}

export class TvMazeProvider implements MediaProvider {
  public readonly id = 'tvmaze';
  private manifest: ProviderManifest = {
    id: 'tvmaze',
    name: 'TVMaze',
    description: 'Catálogo completo de séries, temporadas, episódios, elenco, programação e calendário oficial de estreias.',
    version: '1.0.0',
    officialUrl: 'https://www.tvmaze.com',
    docsUrl: 'https://www.tvmaze.com/api',
    categories: ['metadata', 'catalog', 'availability'],
    capabilities: ['search', 'trending', 'catalog', 'details', 'seasons', 'episodes', 'calendar'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 120,
    countries: ['GLOBAL', 'US', 'BR', 'GB'],
    languages: ['en', 'pt', 'es'],
    mediaTypes: ['series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'CC BY-SA (TVMaze API)',
    attributionRequired: 'Dados de séries fornecidos por TVMaze (CC BY-SA)',
    priority: 90,
    enabled: true,
    cacheTtlSeconds: 1800,
    syncIntervalHours: 6,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor TVMaze inicializado.');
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

  private mapShow(show: TvMazeShow): MediaItem {
    const year = show.premiered ? parseInt(show.premiered.slice(0, 4), 10) : undefined;
    const genres = (show.genres || []).map((g) => GENRE_PT[g] || g);
    const networkName = show.network?.name || show.webChannel?.name;
    const countryCode = show.network?.country?.code || show.webChannel?.country?.code || 'INTL';
    const isPt = (show.language || '').toLowerCase().includes('portuguese') || countryCode === 'BR';
    const todayIso = new Date().toISOString().slice(0, 10);
    const isUpcoming = Boolean(show.premiered && show.premiered > todayIso);

    return {
      id: `tvmaze:${show.id}`,
      providerId: this.id,
      providerName: this.manifest.name,
      mediaType: 'series',
      contentKind: 'feature',
      title: sanitizeText(show.name, 160),
      originalTitle: sanitizeText(show.name, 160),
      synopsis: sanitizeText(show.summary || 'Série catalogada via TVMaze. Conecte uma biblioteca pessoal ou verifique disponibilidade em plataformas oficiais.', 600),
      year: year && year >= 1950 ? year : undefined,
      releaseDate: show.premiered,
      releaseType: isUpcoming ? 'upcoming' : show.webChannel ? 'digital' : 'broadcast',
      territory: countryCode,
      isUpcoming,
      isCompleteSeries: false,
      durationMinutes: show.averageRuntime || show.runtime || undefined,
      rating: typeof show.rating?.average === 'number' ? show.rating.average : undefined,
      ratingSource: show.rating?.average ? 'TVMaze' : undefined,
      genres: genres.length > 0 ? genres : ['Série'],
      languages: [show.language || 'English'],
      hasPortugueseAudio: isPt,
      country: show.network?.country?.name || show.webChannel?.country?.name,
      posterUrl: show.image?.original || show.image?.medium,
      backdropUrl: show.image?.original || show.image?.medium,
      thumbnailUrl: show.image?.medium || show.image?.original,
      hasAds: false,
      hasUnknownAds: true,
      isFree: false,
      isPlayable: false,
      availability: networkName ? 'external_platform' : 'no_source',
      externalIds: {
        tvmazeId: String(show.id),
        imdbId: show.externals?.imdb || undefined,
      },
      sourceUrl: show.url,
      provenance: ['TVMaze'],
    };
  }

  async getShowsPage(page = 0, limit = 40): Promise<MediaItem[]> {
    if (!this.manifest.enabled) return [];
    const safePage = Math.max(0, Math.min(250, page));
    const cacheKey = `tvmaze:shows:p${safePage}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const shows = await fetchWithResilience<TvMazeShow[]>(this.id, `https://api.tvmaze.com/shows?page=${safePage}`);
      const items = shows
        .filter((s) => Boolean(s.image?.original || s.image?.medium) && isFictionShow(s))
        .sort((a, b) => (b.rating?.average || 0) - (a.rating?.average || 0))
        .slice(0, limit)
        .map((s) => this.mapShow(s));

      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, items.length);
      return items;
    });
  }

  async getTrending(limit = 24, page = 0): Promise<MediaItem[]> {
    return this.getShowsPage(page, limit);
  }

  async getCatalog(_category?: string, limit = 24, page = 0): Promise<MediaItem[]> {
    return this.getShowsPage(page, limit);
  }

  /**
   * Fetches recent episodes aired today/yesterday across broadcast + global web streaming
   * (captures new episodes of older series as well; never assumes BR video availability).
   */
  async getRecentEpisodes(limit = 24): Promise<MediaItem[]> {
    if (!this.manifest.enabled) return [];
    const cacheKey = `tvmaze:recent_eps:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, 1800, async () => {
      const today = new Date().toISOString().slice(0, 10);
      const [brRes, webRes, usRes] = await Promise.allSettled([
        fetchWithResilience<TvMazeScheduleItem[]>(this.id, `https://api.tvmaze.com/schedule?country=BR&date=${today}`),
        fetchWithResilience<Array<{ id: number; name: string; season: number; number: number | null; airdate: string; airtime?: string; _embedded?: { show?: TvMazeShow } }>>(
          this.id,
          `https://api.tvmaze.com/schedule/web?date=${today}`,
        ),
        fetchWithResilience<TvMazeScheduleItem[]>(this.id, `https://api.tvmaze.com/schedule?country=US&date=${today}`),
      ]);

      const eps: MediaItem[] = [];
      const seen = new Set<string>();

      const pushEp = (show: TvMazeShow | undefined, epId: number, season: number, epNum: number | null, epName: string, airdate: string, territory: string, isWeb: boolean) => {
        if (!show || !show.id || !isFictionShow(show) || eps.length >= limit) return;
        const badge = epNum != null ? `T${String(season).padStart(2, '0')}E${String(epNum).padStart(2, '0')}` : `T${String(season).padStart(2, '0')} · Especial`;
        const key = `${show.id}:${badge}`;
        if (seen.has(key)) return;
        seen.add(key);

        const mapped = this.mapShow(show);
        eps.push({
          ...mapped,
          id: `tvmaze:${show.id}`, // links directly to parent series details
          contentKind: 'episode',
          title: `${mapped.title} — ${badge}`,
          synopsis: `${epName}. Exibição registrada em ${airdate} (${territory}). Metadados via TVMaze; disponibilidade de vídeo depende de fonte autorizada.`,
          releaseDate: airdate || today,
          releaseType: isWeb ? 'digital' : 'broadcast',
          territory,
          episodeBadge: badge,
          parentSeriesId: `tvmaze:${show.id}`,
          parentSeriesTitle: mapped.title,
        });
      };

      if (brRes.status === 'fulfilled') {
        for (const e of brRes.value.slice(0, 10)) {
          pushEp(e.show, e.id, e.season, e.number, e.name, e.airdate, 'BR', false);
        }
      }
      if (webRes.status === 'fulfilled') {
        for (const e of webRes.value.slice(0, 14)) {
          const sh = e._embedded?.show;
          pushEp(sh, e.id, e.season, e.number, e.name, e.airdate, sh?.webChannel?.country?.code || 'GLOBAL', true);
        }
      }
      if (usRes.status === 'fulfilled') {
        for (const e of usRes.value.slice(0, 12)) {
          pushEp(e.show, e.id, e.season, e.number, e.name, e.airdate, 'US (estreia externa)', false);
        }
      }
      return eps;
    });
  }

  async search(query: string, limit = 16): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !query.trim()) return [];
    const cacheKey = `tvmaze:search:${query.toLowerCase()}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const res = await fetchWithResilience<{ score: number; show: TvMazeShow }[]>(
        this.id,
        `https://api.tvmaze.com/search/shows?q=${encodeURIComponent(query)}`,
      );
      return res
        .filter((r) => isFictionShow(r.show))
        .slice(0, limit)
        .map((r) => this.mapShow(r.show));
    });
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled) return null;
    const cacheKey = `tvmaze:details:${nativeId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const [show, seasonsRaw, episodesRaw, castRaw] = await Promise.all([
        fetchWithResilience<TvMazeShow>(this.id, `https://api.tvmaze.com/shows/${encodeURIComponent(nativeId)}`),
        fetchWithResilience<TvMazeSeason[]>(this.id, `https://api.tvmaze.com/shows/${encodeURIComponent(nativeId)}/seasons`).catch(() => [] as TvMazeSeason[]),
        fetchWithResilience<(TvMazeEpisode & { type?: string })[]>(this.id, `https://api.tvmaze.com/shows/${encodeURIComponent(nativeId)}/episodes?specials=1`).catch(() => [] as (TvMazeEpisode & { type?: string })[]),
        fetchWithResilience<TvMazeCast[]>(this.id, `https://api.tvmaze.com/shows/${encodeURIComponent(nativeId)}/cast`).catch(() => [] as TvMazeCast[]),
      ]);

      const mapped = this.mapShow(show);
      const episodesBySeason = new Map<number, EpisodeItem[]>();
      for (const ep of episodesRaw) {
        const isSpecial = ep.type === 'significant_special' || ep.type === 'insignificant_special' || ep.number === null;
        const seasonKey = isSpecial ? 0 : ep.season;
        const list = episodesBySeason.get(seasonKey) || [];
        list.push({
          id: `tvmaze-ep-${ep.id}`,
          seasonNumber: seasonKey,
          episodeNumber: ep.number ?? list.length + 1,
          title: sanitizeText(ep.name, 140),
          synopsis: sanitizeText(ep.summary || 'Sinopse não disponível no TVMaze.', 420),
          airDate: ep.airdate,
          durationMinutes: ep.runtime || mapped.durationMinutes,
          rating: typeof ep.rating?.average === 'number' ? ep.rating.average : undefined,
          thumbnailUrl: ep.image?.original || ep.image?.medium || mapped.backdropUrl,
          isPlayable: false,
          isSpecial,
          availability: mapped.availability,
        });
        episodesBySeason.set(seasonKey, list);
      }

      const seasons: SeasonItem[] = seasonsRaw.map((s) => {
        const eps = episodesBySeason.get(s.number) || [];
        return {
          id: `tvmaze-season-${s.id}`,
          seasonNumber: s.number,
          name: s.name?.trim() ? `Temporada ${s.number} · ${s.name}` : `Temporada ${s.number}`,
          episodeCount: eps.length || s.episodeOrder || 0,
          premiereDate: s.premiereDate,
          posterUrl: s.image?.original || s.image?.medium || mapped.posterUrl,
          episodes: eps,
        };
      });

      const specials = episodesBySeason.get(0);
      if (specials && specials.length > 0) {
        seasons.push({
          id: `tvmaze-specials-${show.id}`,
          seasonNumber: 0,
          name: `Especiais (${specials.length})`,
          episodeCount: specials.length,
          posterUrl: mapped.posterUrl,
          episodes: specials,
        });
      }

      const cast: CastMember[] = castRaw.slice(0, 16).map((c) => ({
        id: `tvmaze-person-${c.person.id}`,
        name: c.person.name,
        character: c.character?.name,
        role: 'Elenco',
        imageUrl: c.person.image?.medium || c.person.image?.original,
      }));

      const networkName = show.network?.name || show.webChannel?.name;

      const details: MediaDetails = {
        ...mapped,
        status: show.status,
        studios: networkName ? [networkName] : [],
        totalSeasons: seasons.filter((s) => s.seasonNumber > 0).length,
        totalEpisodes: episodesRaw.length,
        expectedEpisodes: episodesRaw.length,
        availableEpisodes: 0,
        isCompleteSeries: false,
        cast,
        seasons,
        trailers: [],
        sources: [],
        similar: [],
        externalWatchProviders: networkName
          ? [{ name: networkName, type: 'flatrate', url: show.url }]
          : undefined,
      };

      return details;
    });
  }

  async getCalendar(): Promise<CalendarEvent[]> {
    if (!this.manifest.enabled) return [];
    const cacheKey = 'tvmaze:schedule';
    return globalCache.getOrSetSWR(cacheKey, 1800, async () => {
      const today = new Date().toISOString().slice(0, 10);
      const [brItems, usItems] = await Promise.allSettled([
        fetchWithResilience<TvMazeScheduleItem[]>(this.id, `https://api.tvmaze.com/schedule?country=BR&date=${today}`),
        fetchWithResilience<TvMazeScheduleItem[]>(this.id, `https://api.tvmaze.com/schedule?country=US&date=${today}`),
      ]);

      const merged: Array<{ ep: TvMazeScheduleItem; territory: string }> = [
        ...(brItems.status === 'fulfilled'
          ? brItems.value.filter((ep) => isFictionShow(ep.show)).slice(0, 12).map((ep) => ({ ep, territory: 'BR' }))
          : []),
        ...(usItems.status === 'fulfilled'
          ? usItems.value.filter((ep) => isFictionShow(ep.show)).slice(0, 18).map((ep) => ({ ep, territory: 'US (estreia externa)' }))
          : []),
      ];

      return merged.slice(0, 28).map(({ ep, territory }) => ({
        id: `cal-tvmaze-${ep.id}`,
        date: ep.airdate || today,
        time: ep.airtime || undefined,
        title: ep.show.name,
        subtitle: `T${String(ep.season).padStart(2, '0')}E${String(ep.number || 0).padStart(2, '0')} · ${ep.name}`,
        mediaType: 'series',
        mediaId: `tvmaze:${ep.show.id}`,
        providerId: this.id,
        posterUrl: ep.show.image?.medium || ep.show.image?.original,
        isFree: false,
        seasonNumber: ep.season,
        episodeNumber: ep.number,
        territory,
      }));
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, 'https://api.tvmaze.com/shows/1');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
