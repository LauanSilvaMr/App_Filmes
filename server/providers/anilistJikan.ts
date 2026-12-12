import type {
  CalendarEvent,
  CastMember,
  MediaDetails,
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  TrailerItem,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { KitsuProvider } from './kitsu.ts';
import { ShikimoriProvider } from './shikimori.ts';

interface AniListMedia {
  id: number;
  idMal?: number;
  title: { romaji?: string; english?: string; native?: string };
  description?: string;
  seasonYear?: number;
  startDate?: { year?: number; month?: number; day?: number };
  episodes?: number;
  duration?: number;
  averageScore?: number;
  status?: string;
  format?: string;
  genres?: string[];
  coverImage?: { extraLarge?: string; large?: string };
  bannerImage?: string;
  siteUrl?: string;
  trailer?: { id?: string; site?: string };
  studios?: { nodes?: { name: string }[] };
  characters?: {
    edges?: {
      role?: string;
      node?: { id: number; name?: { full?: string }; image?: { medium?: string } };
    }[];
  };
  nextAiringEpisode?: { episode: number; airingAt: number };
}

interface AniListPageResponse {
  data?: {
    Page?: { media?: AniListMedia[] };
    Media?: AniListMedia;
  };
}

interface JikanItem {
  mal_id: number;
  url?: string;
  title: string;
  title_english?: string;
  title_japanese?: string;
  synopsis?: string;
  year?: number;
  episodes?: number;
  score?: number;
  status?: string;
  genres?: { name: string }[];
  studios?: { name: string }[];
  images?: { jpg?: { large_image_url?: string; image_url?: string } };
  trailer?: { youtube_id?: string; embed_url?: string };
}

interface JikanResponse {
  data?: JikanItem[];
}

const ANILIST_LIST_QUERY = `
query ($page: Int, $perPage: Int, $sort: [MediaSort], $search: String, $status: MediaStatus) {
  Page(page: $page, perPage: $perPage) {
    media(type: ANIME, sort: $sort, search: $search, status: $status, isAdult: false) {
      id
      idMal
      title { romaji english native }
      description(asHtml: false)
      seasonYear
      startDate { year month day }
      episodes
      duration
      averageScore
      status
      format
      genres
      coverImage { extraLarge large }
      bannerImage
      siteUrl
      trailer { id site }
      studios(isMain: true) { nodes { name } }
      nextAiringEpisode { episode airingAt }
    }
  }
}`;

const ANILIST_DETAIL_QUERY = `
query ($id: Int) {
  Media(id: $id, type: ANIME) {
    id
    idMal
    title { romaji english native }
    description(asHtml: false)
    seasonYear
    startDate { year month day }
    episodes
    duration
    averageScore
    status
    format
    genres
    coverImage { extraLarge large }
    bannerImage
    siteUrl
    trailer { id site }
    studios(isMain: true) { nodes { name } }
    characters(perPage: 12, sort: [ROLE, RELEVANCE]) {
      edges {
        role
        node { id name { full } image { medium } }
      }
    }
    nextAiringEpisode { episode airingAt }
  }
}`;

export class AniListJikanProvider implements MediaProvider {
  public readonly id = 'anilist';
  private kitsuFallback = new KitsuProvider();
  private shikimoriFallback = new ShikimoriProvider();
  private manifest: ProviderManifest = {
    id: 'anilist',
    name: 'AniList & Jikan (Animes)',
    description: 'Catálogo especializado de animes da temporada, tendências, próximos lançamentos e calendário com cadeia de fallback AniList → Jikan → Kitsu → Shikimori.',
    version: '2.0.0',
    officialUrl: 'https://anilist.co',
    docsUrl: 'https://anilist.gitbook.io/anilist-apiv2-docs/',
    categories: ['catalog', 'metadata', 'trailer'],
    capabilities: ['search', 'trending', 'catalog', 'details', 'trailers', 'calendar'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 90,
    countries: ['GLOBAL', 'JP', 'BR'],
    languages: ['ja', 'en', 'pt'],
    mediaTypes: ['anime'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'AniList API v2 / Jikan v4 / Kitsu / Shikimori (Uso não comercial)',
    attributionRequired: 'Catálogo de animes fornecido por AniList, Jikan (MAL), Kitsu e Shikimori',
    priority: 89,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.anilist, // 1h
    syncIntervalHours: 1,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor AniList inicializado com fallback em cascata (Jikan → Kitsu → Shikimori).');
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

  private mapAniList(m: AniListMedia): MediaItem {
    const title = m.title.english || m.title.romaji || m.title.native || 'Anime';
    const rating = typeof m.averageScore === 'number' && m.averageScore > 0 ? Number((m.averageScore / 10).toFixed(1)) : undefined;
    const year = m.seasonYear || m.startDate?.year;
    const isUpcoming = m.status === 'NOT_YET_RELEASED';
    const hasExactDate = Boolean(m.startDate?.year && m.startDate?.month && m.startDate?.day);
    const releaseDate = m.startDate?.year
      ? `${m.startDate.year}-${String(m.startDate.month || 1).padStart(2, '0')}-${String(m.startDate.day || 1).padStart(2, '0')}`
      : undefined;
    const altTitles = [m.title.romaji, m.title.native, m.title.english]
      .filter((t): t is string => Boolean(t && t !== title));
    const formatTag = m.format === 'MOVIE' ? 'Filme' : m.format === 'OVA' || m.format === 'SPECIAL' ? 'Especial / OVA' : m.format === 'TV_SHORT' ? 'Curta' : undefined;
    const genres = [...(m.genres || ['Anime']).slice(0, 3), ...(formatTag ? [formatTag] : [])];

    return {
      id: `anilist:${m.id}`,
      providerId: this.id,
      providerName: 'AniList',
      mediaType: 'anime',
      contentKind: m.format === 'SPECIAL' || m.format === 'OVA' ? 'extra' : 'feature',
      title: sanitizeText(title, 160),
      originalTitle: m.title.native ? sanitizeText(m.title.native, 160) : undefined,
      romanizedTitle: m.title.romaji ? sanitizeText(m.title.romaji, 160) : undefined,
      alternativeTitles: altTitles.length > 0 ? altTitles : undefined,
      synopsis: sanitizeText(m.description || 'Anime catalogado no AniList. Reprodução depende de fonte licenciada ou biblioteca pessoal.', 700),
      year: year && year >= 1960 ? year : undefined,
      releaseDate,
      releaseDateUncertain: isUpcoming && !hasExactDate,
      releaseType: isUpcoming ? 'upcoming' : m.format === 'MOVIE' ? 'theatrical' : 'broadcast',
      territory: 'JP / GLOBAL',
      isUpcoming,
      expectedEpisodes: m.episodes || undefined,
      durationMinutes: m.duration || 24,
      rating,
      ratingSource: rating ? 'AniList' : undefined,
      genres,
      languages: ['ja'],
      country: 'Japão',
      posterUrl: m.coverImage?.extraLarge || m.coverImage?.large,
      backdropUrl: m.bannerImage || m.coverImage?.extraLarge,
      thumbnailUrl: m.coverImage?.large || m.coverImage?.extraLarge,
      hasAds: false,
      hasUnknownAds: true,
      isFree: false,
      isPlayable: false,
      hasTrailer: Boolean(m.trailer?.site === 'youtube' && m.trailer.id),
      availability: 'external_platform',
      externalIds: {
        anilistId: String(m.id),
        malId: m.idMal ? String(m.idMal) : undefined,
      },
      sourceUrl: m.siteUrl,
      provenance: ['AniList'],
    };
  }

  private mapJikan(j: JikanItem): MediaItem {
    return {
      id: `jikan:${j.mal_id}`,
      providerId: this.id,
      providerName: 'Jikan (MAL)',
      mediaType: 'anime',
      contentKind: 'feature',
      title: sanitizeText(j.title_english || j.title, 160),
      originalTitle: j.title_japanese ? sanitizeText(j.title_japanese, 160) : j.title,
      romanizedTitle: j.title,
      alternativeTitles: [j.title, j.title_japanese].filter((t): t is string => Boolean(t && t !== (j.title_english || j.title))),
      synopsis: sanitizeText(j.synopsis || 'Anime catalogado via Jikan API.', 700),
      year: j.year,
      isUpcoming: j.status === 'Not yet aired',
      releaseType: j.status === 'Not yet aired' ? 'upcoming' : 'broadcast',
      territory: 'JP / GLOBAL',
      expectedEpisodes: j.episodes || undefined,
      rating: typeof j.score === 'number' ? Number(j.score.toFixed(1)) : undefined,
      ratingSource: j.score ? 'MyAnimeList' : undefined,
      genres: (j.genres || []).map((g) => g.name).slice(0, 4),
      languages: ['ja'],
      country: 'Japão',
      posterUrl: j.images?.jpg?.large_image_url || j.images?.jpg?.image_url,
      backdropUrl: j.images?.jpg?.large_image_url || j.images?.jpg?.image_url,
      thumbnailUrl: j.images?.jpg?.image_url,
      hasAds: false,
      hasUnknownAds: true,
      isFree: false,
      isPlayable: false,
      hasTrailer: Boolean(j.trailer?.youtube_id),
      availability: 'external_platform',
      externalIds: { malId: String(j.mal_id) },
      sourceUrl: j.url,
      provenance: ['Jikan'],
    };
  }

  private async runAniListQuery(variables: Record<string, unknown>): Promise<AniListMedia[]> {
    const res = await fetchWithResilience<AniListPageResponse>(this.id, 'https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: ANILIST_LIST_QUERY, variables }),
    });
    return res.data?.Page?.media || [];
  }

  async getTrending(limit = 20, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled) return [];
    const safePage = Math.max(1, Math.min(30, page));
    const cacheKey = `anilist:trending:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      // 1º: AniList GraphQL
      try {
        const media = await this.runAniListQuery({ page: safePage, perPage: limit, sort: ['TRENDING_DESC'] });
        if (media.length > 0) {
          const items = media.map((m) => this.mapAniList(m));
          getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, items.length);
          return items;
        }
      } catch {
        addProviderLog(this.id, 'warn', 'AniList indisponível — acionando 2º fallback (Jikan).');
      }

      // 2º: Jikan (MyAnimeList)
      try {
        const jikan = await fetchWithResilience<JikanResponse>(
          this.id,
          `https://api.jikan.moe/v4/top/anime?filter=airing&limit=${limit}&page=${safePage}`,
        );
        const items = (jikan.data || []).map((j) => this.mapJikan(j));
        if (items.length > 0) return items;
      } catch {
        addProviderLog(this.id, 'warn', 'Jikan indisponível — acionando 3º fallback (Kitsu).');
      }

      // 3º: Kitsu
      try {
        const kitsuItems = await this.kitsuFallback.getTrending(limit, safePage);
        if (kitsuItems.length > 0) return kitsuItems;
      } catch {
        addProviderLog(this.id, 'warn', 'Kitsu indisponível — acionando 4º fallback (Shikimori).');
      }

      // 4º: Shikimori
      try {
        return await this.shikimoriFallback.getTrending(limit, safePage);
      } catch {
        return [];
      }
    });
  }

  async getCatalog(category = 'trending', limit = 20, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled) return [];
    const safePage = Math.max(1, Math.min(30, page));
    const cacheKey = `anilist:cat:${category}:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const variables: Record<string, unknown> = { page: safePage, perPage: limit };
      if (category === 'season' || category === 'airing') {
        variables.sort = ['POPULARITY_DESC'];
        variables.status = 'RELEASING';
      } else if (category === 'upcoming') {
        variables.sort = ['POPULARITY_DESC'];
        variables.status = 'NOT_YET_RELEASED';
      } else if (category === 'top') {
        variables.sort = ['SCORE_DESC'];
      } else {
        variables.sort = ['TRENDING_DESC'];
      }

      try {
        const media = await this.runAniListQuery(variables);
        return media.map((m) => this.mapAniList(m));
      } catch {
        return this.getTrending(limit, safePage);
      }
    });
  }

  async search(query: string, limit = 12): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !query.trim()) return [];
    const cacheKey = `anilist:search:${query.toLowerCase()}:${limit}`;
    const cached = globalCache.get<MediaItem[]>(cacheKey);
    if (cached) return cached;

    // 1º: AniList
    try {
      const media = await this.runAniListQuery({
        page: 1,
        perPage: limit,
        search: query.trim(),
        sort: ['SEARCH_MATCH'],
      });
      if (media.length > 0) {
        const items = media.map((m) => this.mapAniList(m));
        globalCache.set(cacheKey, items, this.manifest.cacheTtlSeconds);
        return items;
      }
    } catch {
      addProviderLog(this.id, 'warn', `Busca AniList falhou para "${query}" — tentando Jikan.`);
    }

    // 2º: Jikan
    try {
      const jikan = await fetchWithResilience<JikanResponse>(
        this.id,
        `https://api.jikan.moe/v4/anime?q=${encodeURIComponent(query)}&limit=${limit}&sfw=true`,
      );
      const items = (jikan.data || []).map((j) => this.mapJikan(j));
      if (items.length > 0) {
        globalCache.set(cacheKey, items, this.manifest.cacheTtlSeconds);
        return items;
      }
    } catch {
      addProviderLog(this.id, 'warn', `Busca Jikan falhou para "${query}" — tentando Kitsu.`);
    }

    // 3º: Kitsu
    try {
      const kitsuItems = await this.kitsuFallback.search(query, limit);
      if (kitsuItems.length > 0) {
        globalCache.set(cacheKey, kitsuItems, this.manifest.cacheTtlSeconds);
        return kitsuItems;
      }
    } catch {
      addProviderLog(this.id, 'warn', `Busca Kitsu falhou para "${query}" — tentando Shikimori.`);
    }

    // 4º: Shikimori
    try {
      const shikiItems = await this.shikimoriFallback.search(query, limit);
      globalCache.set(cacheKey, shikiItems, this.manifest.cacheTtlSeconds);
      return shikiItems;
    } catch {
      return [];
    }
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled) return null;
    const idNum = parseInt(nativeId, 10);
    if (Number.isNaN(idNum)) return null;

    const cacheKey = `anilist:details:${idNum}`;
    const cached = globalCache.get<MediaDetails>(cacheKey);
    if (cached) return cached;

    const res = await fetchWithResilience<AniListPageResponse>(this.id, 'https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: ANILIST_DETAIL_QUERY, variables: { id: idNum } }),
    });
    const m = res.data?.Media;
    if (!m) return null;
    const mapped = this.mapAniList(m);

    const cast: CastMember[] = (m.characters?.edges || []).map((e, idx) => ({
      id: `al-char-${e.node?.id || idx}`,
      name: e.node?.name?.full || 'Personagem',
      role: e.role === 'MAIN' ? 'Principal' : 'Coadjuvante',
      imageUrl: e.node?.image?.medium,
    }));

    const trailers: TrailerItem[] =
      m.trailer?.site === 'youtube' && m.trailer.id
        ? [
            {
              id: `yt-${m.trailer.id}`,
              name: 'Trailer Oficial',
              site: 'YouTube',
              embedUrl: `https://www.youtube.com/embed/${encodeURIComponent(m.trailer.id)}`,
              watchUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(m.trailer.id)}`,
            },
          ]
        : [];

    const details: MediaDetails = {
      ...mapped,
      status: m.status,
      studios: (m.studios?.nodes || []).map((s) => s.name),
      totalEpisodes: m.episodes || undefined,
      cast,
      trailers,
      sources: [],
      similar: [],
      externalWatchProviders: m.siteUrl
        ? [{ name: 'Ver ficha oficial no AniList', type: 'flatrate', url: m.siteUrl }]
        : undefined,
    };

    globalCache.set(cacheKey, details, this.manifest.cacheTtlSeconds);
    return details;
  }

  async getCalendar(): Promise<CalendarEvent[]> {
    if (!this.manifest.enabled) return [];
    const cacheKey = 'anilist:calendar';
    const cached = globalCache.get<CalendarEvent[]>(cacheKey);
    if (cached) return cached;

    try {
      const media = await this.runAniListQuery({ page: 1, perPage: 16, sort: ['TRENDING_DESC'], status: 'RELEASING' });
      const events: CalendarEvent[] = media
        .filter((m) => m.nextAiringEpisode?.airingAt)
        .map((m) => {
          const dt = new Date(m.nextAiringEpisode!.airingAt * 1000);
          return {
            id: `cal-al-${m.id}-${m.nextAiringEpisode!.episode}`,
            date: dt.toISOString().slice(0, 10),
            time: dt.toISOString().slice(11, 16),
            title: m.title.english || m.title.romaji || 'Anime',
            subtitle: `Episódio ${m.nextAiringEpisode!.episode} · Estreia da temporada`,
            mediaType: 'anime',
            mediaId: `anilist:${m.id}`,
            providerId: this.id,
            posterUrl: m.coverImage?.large,
            isFree: false,
            episodeNumber: m.nextAiringEpisode!.episode,
          };
        });
      globalCache.set(cacheKey, events, 3600);
      return events;
    } catch {
      return [];
    }
  }

  /**
   * Temporada atual em exibição no AniList (com fallback Jikan → Kitsu → Shikimori).
   */
  async getCurrentSeason(limit = 18): Promise<MediaItem[]> {
    return this.getCatalog('season', limit, 1);
  }

  /**
   * Próximos episódios de anime hoje / esta semana via AniList airingSchedule.
   */
  async getAiringScheduleItems(days = 7, limit = 16): Promise<MediaItem[]> {
    if (!this.manifest.enabled) return [];
    const cacheKey = `anilist:airing:${days}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, 3600, async () => {
      const nowSec = Math.floor(Date.now() / 1000);
      const endSec = nowSec + days * 86400;
      const gql = `
        query ($start: Int, $end: Int, $perPage: Int) {
          Page(page: 1, perPage: $perPage) {
            airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: [TIME]) {
              airingAt
              episode
              media {
                id
                idMal
                title { romaji english native }
                description(asHtml: false)
                seasonYear
                genres
                averageScore
                coverImage { extraLarge large }
                bannerImage
                siteUrl
                isAdult
              }
            }
          }
        }
      `;
      try {
        const res = await fetchWithResilience<{
          data?: {
            Page?: {
              airingSchedules?: {
                airingAt: number;
                episode: number;
                media?: AniListMedia & { isAdult?: boolean };
              }[];
            };
          };
        }>(this.id, 'https://graphql.anilist.co', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ query: gql, variables: { start: nowSec, end: endSec, perPage: Math.min(30, limit * 2) } }),
        });

        const schedules = res.data?.Page?.airingSchedules || [];
        const seen = new Set<number>();
        const items: MediaItem[] = [];
        for (const s of schedules) {
          const m = s.media;
          if (!m || m.isAdult || seen.has(m.id)) continue;
          seen.add(m.id);
          const airDate = new Date(s.airingAt * 1000).toISOString().slice(0, 10);
          items.push({
            id: `anilist:${m.id}`,
            providerId: this.id,
            providerName: 'AniList',
            mediaType: 'anime',
            contentKind: 'episode',
            title: sanitizeText(m.title.english || m.title.romaji || 'Anime', 150),
            originalTitle: sanitizeText(m.title.native || m.title.romaji || 'Anime', 150),
            romanizedTitle: m.title.romaji,
            synopsis: sanitizeText(m.description || `Episódio ${s.episode} estreia em ${airDate}.`, 350),
            year: m.seasonYear,
            releaseDate: airDate,
            releaseType: 'broadcast',
            territory: 'GLOBAL',
            episodeBadge: `Ep. ${String(s.episode).padStart(2, '0')}`,
            rating: m.averageScore ? Number((m.averageScore / 10).toFixed(1)) : undefined,
            ratingSource: m.averageScore ? 'AniList' : undefined,
            genres: (m.genres || ['Anime']).slice(0, 4),
            languages: ['ja'],
            posterUrl: m.coverImage?.extraLarge || m.coverImage?.large,
            backdropUrl: m.bannerImage || m.coverImage?.extraLarge,
            hasAds: false,
            isFree: false,
            isPlayable: false,
            availability: 'external_platform',
            externalIds: { anilistId: String(m.id), malId: m.idMal ? String(m.idMal) : undefined },
            sourceUrl: m.siteUrl,
            provenance: ['AniList (airingSchedule)'],
          });
          if (items.length >= limit) break;
        }
        return items;
      } catch {
        return [];
      }
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await this.runAniListQuery({ page: 1, perPage: 1, sort: ['TRENDING_DESC'] });
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
