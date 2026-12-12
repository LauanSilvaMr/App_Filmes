import type {
  AdminOverview,
  CalendarEvent,
  HomeSection,
  LiveTvCatalogResponse,
  MediaDetails,
  MediaItem,
  ProviderSummary,
  RecommendationRequest,
  ResolvedSource,
  SearchFilters,
  SourceHealthEntry,
  SourceRankingWeights,
  SourcesHealthResponse,
} from '../../src/shared/types.ts';
import { addProviderLog, getAllRecentProviderLogs, getProviderMetrics, globalCache } from '../lib/cache.ts';
import { catalogStore } from '../lib/catalogStore.ts';
import { AncineProvider } from './ancine.ts';
import { AniListJikanProvider } from './anilistJikan.ts';
import { buildProviderHealth, defaultValidateStream } from './base.ts';
import { CinemetaProvider } from './cinemeta.ts';
import { DailymotionProvider } from './dailymotion.ts';
import { FanartProvider } from './fanart.ts';
import { ImdbDatasetsProvider } from './imdbDatasets.ts';
import { InternetArchiveProvider } from './internetArchive.ts';
import { IptvOrgProvider } from './iptvOrg.ts';
import { KinoCheckProvider } from './kinocheck.ts';
import { KitsuProvider } from './kitsu.ts';
import { LibraryOfCongressProvider } from './libraryOfCongress.ts';
import { NasaProvider } from './nasa.ts';
import { OpenSubtitlesProvider } from './openSubtitles.ts';
import { PeerTubeProvider } from './peertube.ts';
import { ShikimoriProvider } from './shikimori.ts';
import { StreamingAvailabilityProvider } from './streamingAvailability.ts';
import { OmdbProvider, TmdbProvider } from './tmdbOmdb.ts';
import { TraktProvider } from './trakt.ts';
import { TvMazeProvider } from './tvmaze.ts';
import { WatchmodeProvider } from './watchmode.ts';
import { WikidataProvider } from './wikidata.ts';
import { WikimediaCommonsProvider } from './wikimedia.ts';

export const DEFAULT_SOURCE_WEIGHTS: SourceRankingWeights = {
  stability: 25,
  quality: 20,
  language: 20,
  speed: 15,
  subtitles: 10,
  compatibility: 10,
};

const PT_EN_SYNONYMS: Record<string, string[]> = {
  ficcao: ['sci-fi', 'science fiction', 'scifi'],
  espaco: ['space', 'cosmos', 'nasa', 'apollo', 'mars'],
  terror: ['horror', 'thriller'],
  comedia: ['comedy', 'humor'],
  animacao: ['animation', 'cartoon', 'anime'],
  acao: ['action', 'adventure'],
  aventura: ['adventure', 'action'],
  guerra: ['war', 'history'],
  historia: ['history', 'historical', 'documentary'],
  documentario: ['documentary', 'docs'],
  ciencia: ['science', 'space', 'nasa'],
  suspense: ['thriller', 'mystery', 'noir'],
  misterio: ['mystery', 'detective', 'sherlock'],
  classico: ['classic', 'vintage', 'noir'],
  brasil: ['brazil', 'brazilian', 'portuguese'],
  fantasia: ['fantasy', 'magic'],
  musica: ['music', 'musical'],
  crime: ['crime', 'noir', 'detective'],
};

function normalizeStr(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function boundedLevenshtein(a: string, b: string, maxDist = 2): number {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > maxDist) return maxDist + 1;
  const prev = new Array(b.length + 1).fill(0).map((_, i) => i);
  const curr = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      if (curr[j] < rowMin) rowMin = curr[j];
    }
    if (rowMin > maxDist) return maxDist + 1;
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function expandQueryTerms(normQuery: string): string[] {
  const words = normQuery.split(' ').filter((w) => w.length >= 2);
  const expanded = new Set<string>(words);
  for (const w of words) {
    if (PT_EN_SYNONYMS[w]) {
      for (const syn of PT_EN_SYNONYMS[w]) expanded.add(syn);
    }
    for (const [pt, syns] of Object.entries(PT_EN_SYNONYMS)) {
      if (syns.includes(w)) expanded.add(pt);
    }
  }
  return Array.from(expanded);
}

function computeFuzzyMatchScore(item: MediaItem, normQuery: string, expandedTerms: string[]): number {
  if (!normQuery) return 1;
  const hayTitle = normalizeStr(
    [item.title, item.originalTitle, item.romanizedTitle, ...(item.alternativeTitles || [])].filter(Boolean).join(' '),
  );
  const hayMeta = normalizeStr([...item.genres, item.synopsis.slice(0, 180), item.providerName, item.parentSeriesTitle || ''].join(' '));

  if (hayTitle === normQuery) return 100;
  if (hayTitle.startsWith(normQuery)) return 85;
  if (hayTitle.includes(normQuery)) return 70;
  if (hayMeta.includes(normQuery)) return 45;

  const titleTokens = hayTitle.split(' ').filter((t) => t.length >= 3);
  let score = 0;
  for (const term of expandedTerms) {
    if (hayTitle.includes(term)) {
      score += 28;
      continue;
    }
    if (hayMeta.includes(term)) {
      score += 14;
      continue;
    }
    if (term.length >= 4) {
      const maxDist = term.length >= 7 ? 2 : 1;
      for (const tok of titleTokens) {
        if (boundedLevenshtein(term, tok, maxDist) <= maxDist) {
          score += 22;
          break;
        }
      }
    }
  }
  return score;
}

function isWithinReleaseWindow(releaseDate: string | undefined, windowDays: number): boolean {
  if (!releaseDate) return false;
  const parsed = Date.parse(releaseDate);
  if (!Number.isFinite(parsed)) return false;
  const now = Date.now();
  const diffDays = (now - parsed) / 86_400_000;
  return diffDays >= -2 && diffDays <= windowDays;
}

function computePercentiles(samples: number[]): { p50: number; p95: number; p99: number } {
  if (samples.length === 0) return { p50: 0, p95: 0, p99: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const pick = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
  return {
    p50: Math.round(pick(50)),
    p95: Math.round(pick(95)),
    p99: Math.round(pick(99)),
  };
}

export function scoreSource(
  source: ResolvedSource,
  weights: SourceRankingWeights = DEFAULT_SOURCE_WEIGHTS,
  preferredLang = 'pt-BR',
): ResolvedSource {
  const sumW = Math.max(
    1,
    weights.stability + weights.quality + weights.language + weights.speed + weights.subtitles + weights.compatibility,
  );

  const stabRatio = Math.min(1, Math.max(0, source.stabilityScore / 100));
  const resMap =
    source.bestResolution >= 2160
      ? 1
      : source.bestResolution >= 1080
        ? 0.95
        : source.bestResolution >= 720
          ? 0.8
          : source.bestResolution >= 480
            ? 0.6
            : 0.4;

  const prefPrefix = preferredLang.toLowerCase().slice(0, 2);
  const srcLang = source.language.toLowerCase();
  const hasPtSub = source.subtitles.some((s) => s.language.toLowerCase().startsWith(prefPrefix));
  let langRatio = 0.55;
  if (srcLang.startsWith(prefPrefix)) langRatio = 1.0;
  else if (hasPtSub) langRatio = 0.85;
  else if (source.subtitles.length > 0) langRatio = 0.7;

  const speedRatio =
    source.estimatedSpeedMs <= 150
      ? 1
      : source.estimatedSpeedMs <= 300
        ? 0.88
        : source.estimatedSpeedMs <= 600
          ? 0.72
          : 0.5;

  const subRatio = hasPtSub ? 1 : source.subtitles.length > 0 ? 0.75 : 0.2;
  const compatRatio =
    source.playbackType === 'direct' || source.playbackType === 'personal'
      ? 1
      : source.playbackType === 'hls'
        ? 0.92
        : 0.65;

  const stability = Number((((stabRatio * weights.stability) / sumW) * 100).toFixed(1));
  const quality = Number((((resMap * weights.quality) / sumW) * 100).toFixed(1));
  const language = Number((((langRatio * weights.language) / sumW) * 100).toFixed(1));
  const speed = Number((((speedRatio * weights.speed) / sumW) * 100).toFixed(1));
  const subtitles = Number((((subRatio * weights.subtitles) / sumW) * 100).toFixed(1));
  const compatibility = Number((((compatRatio * weights.compatibility) / sumW) * 100).toFixed(1));

  const adPenalty = source.hasAds ? 12 : 0;
  const total = Math.max(
    0,
    Math.min(100, Math.round(stability + quality + language + speed + subtitles + compatibility - adPenalty)),
  );

  return {
    ...source,
    score: { total, stability, quality, language, speed, subtitles, compatibility },
  };
}

export function rankSources(
  sources: ResolvedSource[],
  weights: SourceRankingWeights = DEFAULT_SOURCE_WEIGHTS,
  preferredLang = 'pt-BR',
): ResolvedSource[] {
  const scored = sources
    .filter((s) => s.license.verified && (s.license.allowsDirectPlay || s.playbackType === 'embed') && s.variants.length > 0)
    .map((s) => scoreSource(s, weights, preferredLang))
    .sort((a, b) => b.score.total - a.score.total);

  if (scored.length === 0) return [];

  const maxRes = Math.max(...scored.map((s) => s.bestResolution));
  const maxStab = Math.max(...scored.map((s) => s.stabilityScore));

  return scored.map((s, idx) => {
    const indicators = new Set(s.indicators);
    if (idx === 0) indicators.add('recommended');
    if (s.bestResolution === maxRes && maxRes >= 720) indicators.add('best_quality');
    if (s.stabilityScore === maxStab) indicators.add('most_stable');
    if (s.bestResolution <= 480) indicators.add('low_bandwidth');
    if (s.playbackType === 'direct') indicators.add('direct_play');
    if (s.origin === 'personal_library') indicators.add('personal_library');
    return { ...s, indicators: Array.from(indicators) };
  });
}

// Verified multi-episode public-domain series on Internet Archive (real episodes validated via /metadata)
const VERIFIED_IA_SERIES_IDS = ['SherlockHolmes1954', 'Bonanza_pd'];

class ProviderEngine {
  // Provedores originais preservados
  public readonly internetArchive = new InternetArchiveProvider();
  public readonly wikimedia = new WikimediaCommonsProvider();
  public readonly peertube = new PeerTubeProvider();
  public readonly nasa = new NasaProvider();
  public readonly tvmaze = new TvMazeProvider();
  public readonly anilist = new AniListJikanProvider();
  public readonly tmdb = new TmdbProvider();
  public readonly omdb = new OmdbProvider();

  // Novos provedores gratuitos — vídeo completo / TV ao Vivo / embed oficial
  public readonly libraryOfCongress = new LibraryOfCongressProvider();
  public readonly iptvOrg = new IptvOrgProvider();
  public readonly dailymotion = new DailymotionProvider();

  // Novos provedores gratuitos — catálogo, fallbacks de anime, trailers e datasets
  public readonly kitsu = new KitsuProvider();
  public readonly shikimori = new ShikimoriProvider();
  public readonly cinemeta = new CinemetaProvider();
  public readonly wikidata = new WikidataProvider();
  public readonly kinocheck = new KinoCheckProvider();
  public readonly imdbDatasets = new ImdbDatasetsProvider();
  public readonly ancine = new AncineProvider();

  // Novos provedores opcionais com chave (standby até configurar no .env do servidor)
  public readonly trakt = new TraktProvider();
  public readonly watchmode = new WatchmodeProvider();
  public readonly streamingAvailability = new StreamingAvailabilityProvider();
  public readonly openSubtitles = new OpenSubtitlesProvider();
  public readonly fanart = new FanartProvider();

  private startedAt = Date.now();
  private totalApiRequests = 0;
  private totalApiLatencyMs = 0;
  private recentLatencies: number[] = [];
  private hourlyStats: { label: string; requests: number; cacheHits: number; errors: number; avgMs: number }[] = [];
  private bootstrapPromise: Promise<void> | null = null;
  private hourlyTimer: NodeJS.Timeout | null = null;
  private dailyTimer: NodeJS.Timeout | null = null;
  private scheduledJobs = [
    {
      id: 'hourly_trends_calendar',
      name: 'Tendências e Calendário (Hora em Hora)',
      intervalHours: 1,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
    {
      id: 'sync_incremental',
      name: 'Sincronização Incremental Multi-Provedor',
      intervalHours: 6,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
    {
      id: 'daily_datasets_channels',
      name: 'Datasets IMDb, Canais iptv-org e Ancine (Diário)',
      intervalHours: 24,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
    {
      id: 'cleanup_cache',
      name: 'Limpeza Preventiva de Cache',
      intervalHours: 24,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
  ];

  private allProviders() {
    return [
      this.internetArchive,
      this.peertube,
      this.nasa,
      this.wikimedia,
      this.libraryOfCongress,
      this.iptvOrg,
      this.dailymotion,
      this.tvmaze,
      this.anilist,
      this.kitsu,
      this.shikimori,
      this.cinemeta,
      this.wikidata,
      this.kinocheck,
      this.imdbDatasets,
      this.ancine,
      this.tmdb,
      this.omdb,
      this.trakt,
      this.watchmode,
      this.streamingAvailability,
      this.openSubtitles,
      this.fanart,
    ];
  }

  async initializeAll(): Promise<void> {
    await Promise.allSettled(this.allProviders().map((p) => p.initialize()));
    this.recordTimeseriesPoint(0);

    // Ensure initial catalog hydration runs in background (non-blocking for HTTP startup)
    this.bootstrapPromise = this.hydrateInitialCatalog().catch((err) => {
      console.error('Non-fatal initial catalog hydration error:', err);
    });

    // Cron horário: tendências (Trakt/Cinemeta/AniList/KinoCheck) + calendário (TVMaze/AniList/Trakt)
    if (!this.hourlyTimer) {
      this.hourlyTimer = setInterval(() => {
        void this.runScheduledSync('hourly_trends_calendar');
      }, 3600_000);
      this.hourlyTimer.unref();
    }

    // Cron diário: canais iptv-org, IMDb Datasets .tsv.gz, Ancine BR e Wikidata domínio público
    if (!this.dailyTimer) {
      this.dailyTimer = setInterval(() => {
        void this.runScheduledSync('daily_datasets_channels');
      }, 24 * 3600_000);
      this.dailyTimer.unref();
    }
  }

  private async ensureHydrated(): Promise<void> {
    if (catalogStore.getAllItems().length >= 30) return;
    if (!this.bootstrapPromise) {
      this.bootstrapPromise = this.hydrateInitialCatalog();
    }
    await Promise.race([
      this.bootstrapPromise,
      new Promise<void>((resolve) => setTimeout(resolve, 6500)),
    ]);
  }

  private async hydrateInitialCatalog(): Promise<void> {
    const nowIso = new Date().toISOString();
    const tasks = [
      this.internetArchive.getCatalog('blender_open', 8, 1),
      this.internetArchive.getTrending(24, 1),
      this.internetArchive.getCatalog('documentaries', 18, 1),
      this.internetArchive.getCatalog('animation', 16, 1),
      this.internetArchive.getCatalog('classic_tv', 14, 1),
      this.internetArchive.getCatalog('brazilian', 14, 1),
      this.internetArchive.getCatalog('recent_added', 16, 1),
      this.nasa.getCatalog('James Webb Apollo Mars Artemis', 18, 1),
      this.peertube.getTrending(20, 1, '-views'),
      this.peertube.getTrending(16, 1, '-publishedAt'),
      this.wikimedia.getCatalog('documentary', 16, 1),
      this.tvmaze.getShowsPage(0, 36),
      this.anilist.getTrending(20, 1),
      this.anilist.getCatalog('upcoming', 16, 1),
      this.anilist.getCatalog('season', 16, 1),
      this.tmdb.getNowPlayingBR(1, 20),
      this.tmdb.getUpcomingBR(1, 16),
      this.tmdb.discoverRecent('movie', {
        dateGte: new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10),
        dateLte: nowIso.slice(0, 10),
        page: 1,
        region: 'BR',
        limit: 20,
      }),
      this.tmdb.discoverRecent('tv', {
        dateGte: new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10),
        dateLte: nowIso.slice(0, 10),
        page: 1,
        region: 'BR',
        limit: 16,
      }),
      // Novas fontes gratuitas e opcionais
      this.libraryOfCongress.getCatalog('films', 14, 1),
      this.cinemeta.getTopCatalog('movie', 20, 1),
      this.cinemeta.getTopCatalog('series', 20, 1),
      this.kinocheck.getLatestTrailers(18),
      this.ancine.getCatalog('br', 18),
      this.wikidata.getCatalog('public_domain', 12),
      this.trakt.getTrending(16),
    ];

    const settled = await Promise.allSettled(tasks);
    const collected: MediaItem[] = [];
    for (const r of settled) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        collected.push(...r.value);
      }
    }
    if (collected.length > 0) {
      catalogStore.upsertBatch(collected);
    }

    // Hydrate verified multi-episode public-domain series (e.g. Sherlock Holmes 1954 — 39 real playable MP4 episodes!)
    const seriesDetailsRes = await Promise.allSettled(
      VERIFIED_IA_SERIES_IDS.map((id) => this.internetArchive.getDetails(id)),
    );
    const seriesItems: MediaItem[] = [];
    const playableEpisodeCards: MediaItem[] = [];
    for (const r of seriesDetailsRes) {
      if (r.status === 'fulfilled' && r.value) {
        const d = r.value;
        seriesItems.push(d);
        const eps = d.seasons?.[0]?.episodes || [];
        for (const ep of eps.slice(0, 6)) {
          if (ep.isPlayable) {
            playableEpisodeCards.push({
              id: ep.id,
              providerId: d.providerId,
              providerName: d.providerName,
              mediaType: 'series',
              contentKind: 'episode',
              title: `${d.title} — ${ep.title}`,
              synopsis: ep.synopsis,
              year: d.year,
              releaseDate: ep.airDate || d.releaseDate,
              releaseType: 'archive',
              territory: d.territory || 'GLOBAL',
              addedAt: nowIso,
              episodeBadge: `T${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')}`,
              parentSeriesId: d.id,
              parentSeriesTitle: d.title,
              durationMinutes: ep.durationMinutes,
              genres: d.genres,
              languages: d.languages,
              posterUrl: d.posterUrl,
              backdropUrl: d.backdropUrl,
              thumbnailUrl: ep.thumbnailUrl || d.posterUrl,
              qualityLabel: ep.sources?.[0]?.bestResolution ? `${ep.sources[0].bestResolution}p` : 'MP4',
              hasAds: false,
              hasUnknownAds: false,
              isFree: true,
              isPlayable: true,
              availability: 'free_ad_free',
              externalIds: d.externalIds,
              license: d.license,
              sourceUrl: d.sourceUrl,
              provenance: d.provenance,
            });
          }
        }
      }
    }
    if (seriesItems.length > 0) catalogStore.upsertBatch(seriesItems);

    // Fetch recent broadcast/web episodes from TVMaze + combine with playable classic TV episodes
    const tvEpisodesRes = await this.tvmaze.getRecentEpisodes(24).catch(() => []);
    catalogStore.upsertEpisodes([...playableEpisodeCards, ...tvEpisodesRes]);

    // Initialize sync cursors for each provider at page 1
    const stats = catalogStore.getStats();
    for (const p of this.allProviders()) {
      const m = p.getManifest();
      const cur = catalogStore.getSyncState(m.id);
      const imported = stats.byProvider[m.id]?.total || 0;
      catalogStore.updateSyncState(m.id, {
        page: Math.max(1, cur.page),
        lastRunAt: nowIso,
        nextRunAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
        totalImported: Math.max(cur.totalImported, imported),
        status: m.requiresKey && !m.keyConfigured ? 'needs_key' : imported > 0 ? 'ok' : cur.status,
      });
    }

    const job = this.scheduledJobs.find((j) => j.id === 'sync_incremental');
    if (job) {
      job.lastRunAt = nowIso;
      job.status = 'ok';
    }
    catalogStore.flushNow();
  }

  /**
   * Incremental, paginated, resumable, idempotent catalog expansion.
   * Advances each provider's persisted page cursor without duplicating items or wiping existing data on error.
   */
  async syncIncremental(
    providerId?: string,
    pagesToFetch = 1,
    resetToPage?: number,
  ): Promise<{
    beforeTotal: number;
    afterTotal: number;
    inserted: number;
    updated: number;
    episodesAdded: number;
    providersSynced: { providerId: string; pageFetched: number; inserted: number; updated: number; status: string; error?: string }[];
  }> {
    const beforeTotal = catalogStore.getAllItems().length;
    const targetIds = providerId && providerId !== 'all'
      ? [providerId]
      : ['internet_archive', 'peertube', 'nasa', 'wikimedia_commons', 'tvmaze', 'anilist', 'tmdb'];

    let totalInserted = 0;
    let totalUpdated = 0;
    let episodesAdded = 0;
    const providersSynced: { providerId: string; pageFetched: number; inserted: number; updated: number; status: string; error?: string }[] = [];

    const safePages = Math.max(1, Math.min(3, pagesToFetch));

    for (const pid of targetIds) {
      const st = catalogStore.getSyncState(pid);
      let nextPage = typeof resetToPage === 'number' && resetToPage >= 1 ? resetToPage : Math.max(1, st.page + 1);
      if (nextPage > 15) nextPage = 1; // wrap cleanly around deep catalog pages

      // Skip unconfigured keyed providers honestly
      if (pid === 'tmdb' && !this.tmdb.getManifest().keyConfigured) {
        catalogStore.updateSyncState(pid, { status: 'needs_key', lastError: 'TMDB_API_KEY não configurada.' });
        providersSynced.push({ providerId: pid, pageFetched: 0, inserted: 0, updated: 0, status: 'needs_key' });
        continue;
      }

      catalogStore.updateSyncState(pid, { status: 'running', lastError: null });
      let provInserted = 0;
      let provUpdated = 0;
      let lastFetchedPage = nextPage;

      try {
        for (let step = 0; step < safePages; step++) {
          const pNum = nextPage + step;
          lastFetchedPage = pNum;
          let batch: MediaItem[] = [];

          if (pid === 'internet_archive') {
            const [r1, r2, r3, r4] = await Promise.allSettled([
              this.internetArchive.getTrending(24, pNum),
              this.internetArchive.getCatalog('documentaries', 18, pNum),
              this.internetArchive.getCatalog('classic_tv', 14, pNum),
              this.internetArchive.getCatalog('scifi', 16, pNum),
            ]);
            batch = [
              ...(r1.status === 'fulfilled' ? r1.value : []),
              ...(r2.status === 'fulfilled' ? r2.value : []),
              ...(r3.status === 'fulfilled' ? r3.value : []),
              ...(r4.status === 'fulfilled' ? r4.value : []),
            ];
          } else if (pid === 'peertube') {
            const [r1, r2] = await Promise.allSettled([
              this.peertube.getTrending(20, pNum, '-views'),
              this.peertube.getTrending(16, pNum, '-publishedAt'),
            ]);
            batch = [
              ...(r1.status === 'fulfilled' ? r1.value : []),
              ...(r2.status === 'fulfilled' ? r2.value : []),
            ];
          } else if (pid === 'nasa') {
            batch = await this.nasa.getCatalog('space earth cosmos telescope mission', 20, pNum);
          } else if (pid === 'wikimedia_commons') {
            batch = await this.wikimedia.getCatalog('documentary', 18, pNum);
          } else if (pid === 'tvmaze') {
            const [showsRes, epRes] = await Promise.allSettled([
              this.tvmaze.getShowsPage(Math.max(0, pNum - 1), 40),
              this.tvmaze.getRecentEpisodes(24),
            ]);
            batch = showsRes.status === 'fulfilled' ? showsRes.value : [];
            if (epRes.status === 'fulfilled' && epRes.value.length > 0) {
              episodesAdded += catalogStore.upsertEpisodes(epRes.value);
            }
          } else if (pid === 'anilist') {
            const [r1, r2] = await Promise.allSettled([
              this.anilist.getTrending(20, pNum),
              this.anilist.getCatalog('upcoming', 16, pNum),
            ]);
            batch = [
              ...(r1.status === 'fulfilled' ? r1.value : []),
              ...(r2.status === 'fulfilled' ? r2.value : []),
            ];
          } else if (pid === 'tmdb') {
            const since90 = new Date(Date.now() - 90 * 86400_000).toISOString().slice(0, 10);
            const todayIso = new Date().toISOString().slice(0, 10);
            const [r1, r2, r3, r4] = await Promise.allSettled([
              this.tmdb.getNowPlayingBR(pNum, 20),
              this.tmdb.getUpcomingBR(pNum, 20),
              this.tmdb.discoverRecent('movie', { dateGte: since90, dateLte: todayIso, page: pNum, region: 'BR', limit: 20 }),
              this.tmdb.discoverRecent('tv', { dateGte: since90, dateLte: todayIso, page: pNum, region: 'BR', limit: 16 }),
            ]);
            batch = [
              ...(r1.status === 'fulfilled' ? r1.value : []),
              ...(r2.status === 'fulfilled' ? r2.value : []),
              ...(r3.status === 'fulfilled' ? r3.value : []),
              ...(r4.status === 'fulfilled' ? r4.value : []),
            ];
          }

          const res = catalogStore.upsertBatch(batch);
          provInserted += res.inserted;
          provUpdated += res.updated;
        }

        const nowIso = new Date().toISOString();
        const stats = catalogStore.getStats();
        catalogStore.updateSyncState(pid, {
          page: lastFetchedPage,
          cursor: `page:${lastFetchedPage}`,
          lastRunAt: nowIso,
          nextRunAt: new Date(Date.now() + 6 * 3600_000).toISOString(),
          totalImported: stats.byProvider[pid]?.total || st.totalImported + provInserted,
          lastError: null,
          status: 'ok',
        });

        totalInserted += provInserted;
        totalUpdated += provUpdated;
        providersSynced.push({
          providerId: pid,
          pageFetched: lastFetchedPage,
          inserted: provInserted,
          updated: provUpdated,
          status: 'ok',
        });
        addProviderLog(pid, 'info', `Sync incremental p.${lastFetchedPage}: +${provInserted} novos, ${provUpdated} atualizados.`);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'Erro na sincronização incremental';
        catalogStore.updateSyncState(pid, {
          lastError: msg,
          status: 'error',
        });
        providersSynced.push({
          providerId: pid,
          pageFetched: lastFetchedPage,
          inserted: provInserted,
          updated: provUpdated,
          status: 'error',
          error: msg,
        });
        addProviderLog(pid, 'error', `Falha no sync p.${lastFetchedPage} (cursor preservado): ${msg}`);
      }
    }

    globalCache.clearByPrefix('home:');
    catalogStore.flushNow();

    return {
      beforeTotal,
      afterTotal: catalogStore.getAllItems().length,
      inserted: totalInserted,
      updated: totalUpdated,
      episodesAdded,
      providersSynced,
    };
  }

  recordApiRequest(latencyMs: number, isError = false): void {
    this.totalApiRequests++;
    this.totalApiLatencyMs += latencyMs;
    this.recentLatencies.push(latencyMs);
    if (this.recentLatencies.length > 500) this.recentLatencies.shift();
    this.recordTimeseriesPoint(latencyMs, isError);
  }

  private recordTimeseriesPoint(latencyMs: number, isError = false): void {
    const now = new Date();
    const label = `${String(now.getHours()).padStart(2, '0')}:${String(Math.floor(now.getMinutes() / 5) * 5).padStart(2, '0')}`;
    const last = this.hourlyStats[this.hourlyStats.length - 1];
    if (last && last.label === label) {
      last.requests++;
      last.cacheHits = globalCache.hits;
      if (isError) last.errors++;
      last.avgMs = Math.round((last.avgMs + latencyMs) / 2);
    } else {
      this.hourlyStats.push({
        label,
        requests: 1,
        cacheHits: globalCache.hits,
        errors: isError ? 1 : 0,
        avgMs: Math.round(latencyMs),
      });
      if (this.hourlyStats.length > 16) this.hourlyStats.shift();
    }
  }

  async runScheduledSync(jobId: string): Promise<void> {
    const job = this.scheduledJobs.find((j) => j.id === jobId);
    if (!job || job.status === 'running') return;
    job.status = 'running';
    try {
      if (jobId === 'cleanup_cache') {
        globalCache.clearAll();
      } else if (jobId === 'hourly_trends_calendar' || jobId === 'sync_releases') {
        const [cmM, cmS, kc, trk, eps] = await Promise.allSettled([
          this.cinemeta.getTopCatalog('movie', 24, 1),
          this.cinemeta.getTopCatalog('series', 24, 1),
          this.kinocheck.getLatestTrailers(20),
          this.trakt.getTrending(20),
          this.tvmaze.getRecentEpisodes(24),
        ]);
        const batch: MediaItem[] = [
          ...(cmM.status === 'fulfilled' ? cmM.value : []),
          ...(cmS.status === 'fulfilled' ? cmS.value : []),
          ...(kc.status === 'fulfilled' ? kc.value : []),
          ...(trk.status === 'fulfilled' ? trk.value : []),
        ];
        if (batch.length > 0) catalogStore.upsertBatch(batch);
        if (eps.status === 'fulfilled' && eps.value.length > 0) catalogStore.upsertEpisodes(eps.value);
        await this.getCalendar();
        globalCache.clearByPrefix('home:');
      } else if (jobId === 'daily_datasets_channels') {
        const [locRes, ancRes, wdRes] = await Promise.allSettled([
          this.libraryOfCongress.getCatalog('films', 18, 1),
          this.ancine.getCatalog('br', 24),
          this.wikidata.getCatalog('public_domain', 16),
          this.iptvOrg.loadDataset(true),
          this.imdbDatasets.runDailyImport(400),
        ]);
        const batch: MediaItem[] = [
          ...(locRes.status === 'fulfilled' ? locRes.value : []),
          ...(ancRes.status === 'fulfilled' ? ancRes.value : []),
          ...(wdRes.status === 'fulfilled' ? wdRes.value : []),
        ];
        if (batch.length > 0) catalogStore.upsertBatch(batch);
        globalCache.clearByPrefix('home:');
        catalogStore.flushNow();
      } else if (jobId === 'sync_catalog' || jobId === 'sync_incremental') {
        await this.syncIncremental(undefined, 1);
      } else {
        await this.getHomeFeed(false);
      }
      job.lastRunAt = new Date().toISOString();
      job.status = 'ok';
    } catch {
      job.status = 'error';
    }
  }

  getProvidersSummary(): ProviderSummary[] {
    const stats = catalogStore.getStats();
    return this.allProviders()
      .map((p) => {
        const manifest = p.getManifest();
        const health = buildProviderHealth(manifest);
        const stored = stats.byProvider[manifest.id];
        if (stored) {
          health.catalogCount = Math.max(health.catalogCount, stored.total);
          health.validSourceCount = Math.max(health.validSourceCount, stored.playable);
        }
        return {
          manifest,
          health,
          recentLogs: getProviderMetrics(manifest.id).logs.slice(0, 12),
        };
      })
      .sort((a, b) => b.manifest.priority - a.manifest.priority);
  }

  updateProviderConfig(
    providerId: string,
    patch: { enabled?: boolean; priority?: number; syncIntervalHours?: number },
  ): ProviderSummary | null {
    const target = this.allProviders().find((p) => p.id === providerId);
    if (!target) return null;
    target.updateConfig(patch);
    addProviderLog(providerId, 'info', `Configuração atualizada: ${JSON.stringify(patch)}`);
    globalCache.clearByPrefix('home:');
    return this.getProvidersSummary().find((s) => s.manifest.id === providerId) || null;
  }

  async testProvider(providerId: string): Promise<ProviderSummary | null> {
    const target = this.allProviders().find((p) => p.id === providerId);
    if (!target) return null;
    await target.healthCheck();
    return this.getProvidersSummary().find((s) => s.manifest.id === providerId) || null;
  }

  clearProviderCache(providerId?: string): number {
    if (!providerId || providerId === 'all') return globalCache.clearAll();
    const prefixMap: Record<string, string> = {
      internet_archive: 'ia:',
      wikimedia_commons: 'wm:',
      peertube: 'pt:',
      nasa: 'nasa:',
      tvmaze: 'tvmaze:',
      anilist: 'anilist:',
      tmdb: 'tmdb:',
      omdb: 'omdb:',
    };
    globalCache.clearByPrefix('home:');
    return globalCache.clearByPrefix(prefixMap[providerId] || providerId);
  }

  private buildSectionPools(adFreeOnly: boolean, region = 'BR', releaseWindowDays = 90) {
    const all = catalogStore.getAllItems();
    const recentEps = catalogStore.getRecentEpisodes();

    // Strict Etapa 3 rule: when adFreeOnly is enabled, exclude both known ads AND unknown-ad sources
    const filterAds = (list: MediaItem[]) =>
      adFreeOnly ? list.filter((i) => !i.hasAds && !i.hasUnknownAds) : list;

    const pool = filterAds(all);
    const episodesPool = filterAds(recentEps);

    // 1. Assistir agora: strictly playable, free, ad-free, not upcoming, not trailer-only
    const watchNow = pool
      .filter(
        (i) =>
          i.isPlayable &&
          i.isFree &&
          !i.hasAds &&
          !i.hasUnknownAds &&
          !i.isUpcoming &&
          i.contentKind !== 'trailer' &&
          i.contentKind !== 'scientific',
      )
      .sort((a, b) => {
        const aBlender = a.id.startsWith('ia:BigBuckBunny') || a.id.startsWith('ia:Sintel') || a.id.startsWith('ia:ElephantsDream') || a.id.startsWith('ia:Tears-of-Steel') ? 30 : 0;
        const bBlender = b.id.startsWith('ia:BigBuckBunny') || b.id.startsWith('ia:Sintel') || b.id.startsWith('ia:ElephantsDream') || b.id.startsWith('ia:Tears-of-Steel') ? 30 : 0;
        const aSeries = a.isCompleteSeries ? 20 : 0;
        const bSeries = b.isCompleteSeries ? 20 : 0;
        return bBlender + bSeries + (b.rating || 7) - (aBlender + aSeries + (a.rating || 7));
      });

    // 2. Estreias recentes (strictly genuine releaseDate within windowDays — never confuses old classics!)
    const recentReleases = pool
      .filter((i) => !i.isUpcoming && isWithinReleaseWindow(i.releaseDate, releaseWindowDays))
      .sort((a, b) => {
        const aRegionBoost = a.territory === region ? 1 : 0;
        const bRegionBoost = b.territory === region ? 1 : 0;
        if (bRegionBoost !== aRegionBoost) return bRegionBoost - aRegionBoost;
        return (b.releaseDate || '').localeCompare(a.releaseDate || '');
      });

    // 3. Chegaram ao Lumina (sorted by addedAt desc — includes recently added classics clearly labeled)
    const newlyAdded = [...pool]
      .filter((i) => !i.isUpcoming)
      .sort((a, b) => {
        const cmp = (b.addedAt || '').localeCompare(a.addedAt || '');
        if (cmp !== 0) return cmp;
        return (b.isPlayable ? 1 : 0) - (a.isPlayable ? 1 : 0);
      });

    // 4. Novos episódios (playable classic TV episodes first, then recent broadcast/web episodes)
    const newEpisodes = [...episodesPool].sort((a, b) => {
      if (a.isPlayable !== b.isPlayable) return a.isPlayable ? -1 : 1;
      return (b.releaseDate || b.addedAt || '').localeCompare(a.releaseDate || a.addedAt || '');
    });

    // 5. Séries completas disponíveis (strictly complete & playable series — never incomplete!)
    const completeSeries = pool
      .filter((i) => i.mediaType === 'series' && i.isCompleteSeries === true && i.isPlayable)
      .sort((a, b) => (b.availableEpisodes || 0) - (a.availableEpisodes || 0));

    // 6. Dublados, Legendados em Português & Cinema Brasileiro
    const portugueseBr = pool
      .filter((i) => !i.isUpcoming && (i.hasPortugueseAudio || i.hasPortugueseSubtitles || i.territory === 'BR' || i.languages.some((l) => l.toLowerCase().startsWith('pt') || l.toLowerCase().includes('por'))))
      .sort((a, b) => (b.isPlayable ? 10 : 0) - (a.isPlayable ? 10 : 0));

    // 7. Produções independentes & HLS aberto (PeerTube)
    const independentPeertube = pool
      .filter((i) => i.providerId === 'peertube' && i.isPlayable)
      .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));

    // 8. Animes em alta (não-upcoming)
    const animes = pool
      .filter((i) => i.mediaType === 'anime' && !i.isUpcoming)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    // 9. Séries em destaque (catálogo geral)
    const topSeries = pool
      .filter((i) => i.mediaType === 'series' && !i.isUpcoming && !i.isCompleteSeries)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    // 10. Documentários & Acervo Histórico (excluding NASA so NASA stays in its own scientific section)
    const documentaries = pool
      .filter((i) => i.mediaType === 'documentary' && i.providerId !== 'nasa' && i.contentKind !== 'scientific')
      .sort((a, b) => (b.isPlayable ? 10 : 0) - (a.isPlayable ? 10 : 0));

    // 11. Ciência & Espaço — NASA (dedicated scientific section!)
    const nasaScience = pool
      .filter((i) => i.providerId === 'nasa' || i.contentKind === 'scientific')
      .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));

    // 12. Clássicos & Animações Restauradas
    const classics = pool
      .filter((i) => i.providerId === 'internet_archive' && i.isPlayable && i.mediaType !== 'documentary' && (!i.year || i.year <= 2005))
      .sort((a, b) => (b.year || 0) - (a.year || 0));

    // 13. Em breve (strictly isUpcoming — excluded from Assistir agora)
    const upcoming = pool
      .filter((i) => i.isUpcoming === true)
      .sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));

    // 14. Em alta TMDB (when key configured)
    const tmdbTrending = pool.filter((i) => i.providerId === 'tmdb' && !i.isUpcoming);

    // 15. Populares — Filmes & Séries (Cinemeta + Trakt)
    const popularMovies = pool
      .filter((i) => (i.providerId === 'cinemeta' || i.providerId === 'trakt') && i.mediaType === 'movie')
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    const popularSeries = pool
      .filter((i) => (i.providerId === 'cinemeta' || i.providerId === 'trakt') && i.mediaType === 'series')
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    // 16. Trailers recentes (KinoCheck — YouTube oficial)
    const recentTrailers = pool
      .filter((i) => i.providerId === 'kinocheck' || i.mediaType === 'trailer')
      .sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));

    // 17. Cinema Brasileiro (Ancine dados.gov.br + acervo brasileiro)
    const cinemaBrasileiro = pool
      .filter(
        (i) =>
          i.providerId === 'ancine' ||
          i.country === 'BR' ||
          i.country === 'Brasil' ||
          i.hasPortugueseAudio ||
          i.territory === 'BR',
      )
      .sort((a, b) => (b.isPlayable ? 10 : 0) - (a.isPlayable ? 10 : 0));

    return {
      watch_now: watchNow,
      recent_releases: recentReleases,
      newly_added: newlyAdded,
      new_episodes: newEpisodes,
      complete_series: completeSeries,
      portuguese_br: cinemaBrasileiro.length > 0 ? cinemaBrasileiro : portugueseBr,
      independent_peertube: independentPeertube,
      trending_animes: animes,
      top_series: topSeries,
      documentaries,
      nasa_science: nasaScience,
      classics,
      upcoming,
      trending_br: tmdbTrending,
      popular_movies: popularMovies,
      popular_series: popularSeries,
      recent_trailers: recentTrailers,
    };
  }

  async getHomeFeed(
    adFreeOnly = false,
    region = 'BR',
    releaseWindowDays: 7 | 30 | 90 = 90,
  ): Promise<{ hero: MediaItem[]; sections: HomeSection[]; generatedAt: string; region: string; releaseWindowDays: number }> {
    await this.ensureHydrated();

    const cacheKey = `home:feed:${adFreeOnly}:${region}:${releaseWindowDays}`;
    const cached = globalCache.get<{
      hero: MediaItem[];
      sections: HomeSection[];
      generatedAt: string;
      region: string;
      releaseWindowDays: number;
    }>(cacheKey);
    if (cached) return cached;

    const pools = this.buildSectionPools(adFreeOnly, region, releaseWindowDays);

    // Hero prioritizes real playable highlights (Blender Open Movies, Sherlock Holmes 1954 complete series, NASA, PeerTube)
    const heroCandidates = deduplicateMedia([
      ...pools.watch_now.slice(0, 3),
      ...pools.complete_series.slice(0, 1),
      ...pools.nasa_science.slice(0, 1),
      ...pools.independent_peertube.slice(0, 1),
      ...pools.recent_releases.slice(0, 1),
    ]);
    const hero = heroCandidates.slice(0, 6);

    const sections: HomeSection[] = [];
    const pushSection = (
      id: keyof typeof pools,
      title: string,
      subtitle: string,
      cardVariant: HomeSection['cardVariant'],
      limit = 14,
      extra?: Partial<HomeSection>,
    ) => {
      const list = pools[id];
      if (!list || list.length === 0) return;
      sections.push({
        id,
        title,
        subtitle,
        cardVariant,
        items: list.slice(0, limit),
        totalAvailable: list.length,
        hasMore: list.length > limit,
        ...extra,
      });
    };

    pushSection(
      'watch_now',
      'Assistir agora — Gratuitos e sem anúncios',
      'Reprodução direta verificada em obras integrais com licença aberta',
      'poster',
      14,
    );
    pushSection(
      'recent_releases',
      `Estreias recentes (${releaseWindowDays} dias)`,
      `Lançamentos reais dos últimos ${releaseWindowDays} dias (${region}) com data e modalidade verificadas`,
      'backdrop',
      14,
      { supportsWindowFilter: true },
    );
    pushSection(
      'complete_series',
      'Séries completas disponíveis para assistir',
      'Temporadas integrais em domínio público prontas para maratonar no player',
      'poster',
      12,
    );
    pushSection(
      'new_episodes',
      'Novos episódios',
      'Episódios recentes da grade e episódios completos prontos para reprodução',
      'backdrop',
      14,
    );
    pushSection(
      'newly_added',
      'Chegaram ao Lumina',
      'Obras recém-catalogadas no acervo (incluindo clássicos restaurados recém-adicionados)',
      'poster',
      14,
    );
    pushSection(
      'portuguese_br',
      'Cinema Brasileiro & Português',
      'Obras nacionais via Ancine (dados.gov.br) e acervo em língua portuguesa',
      'poster',
      14,
    );
    pushSection(
      'popular_movies',
      'Populares — Filmes',
      'Destaques mundiais via Cinemeta (Stremio) e Trakt',
      'top10',
      12,
    );
    pushSection(
      'popular_series',
      'Populares — Séries',
      'Séries mais populares com guia de temporadas via Cinemeta e Trakt',
      'top10',
      12,
    );
    pushSection(
      'recent_trailers',
      'Trailers recentes',
      'Lançamentos oficiais via KinoCheck reproduzidos pelo player oficial do YouTube',
      'backdrop',
      14,
    );
    pushSection(
      'independent_peertube',
      'Produções independentes & HLS aberto',
      'Instâncias PeerTube federadas com streaming adaptativo aberto',
      'backdrop',
      14,
    );
    if (pools.trending_br.length > 0) {
      pushSection(
        'trending_br',
        'Em alta no Brasil (TMDB)',
        'Tendências regionais em pt-BR via TMDB',
        'top10',
        10,
      );
    }
    pushSection(
      'top_series',
      'Séries em destaque no catálogo',
      'Guia de temporadas, episódios e calendário via TVMaze',
      'top10',
      10,
    );
    pushSection(
      'trending_animes',
      'Animes em alta na temporada',
      'Catálogo em cascata AniList → Jikan → Kitsu → Shikimori',
      'poster',
      14,
    );
    pushSection(
      'documentaries',
      'Documentários & Acervo Histórico',
      'Documentários integrais via Internet Archive e Wikimedia Commons',
      'backdrop',
      14,
    );
    pushSection(
      'nasa_science',
      'Ciência & Espaço — NASA',
      'Acervo científico oficial em alta definição da NASA (domínio público)',
      'backdrop',
      14,
    );
    pushSection(
      'classics',
      'Clássicos & Animações Restauradas',
      'Cinema clássico, sci-fi retrô e animações históricas em domínio público',
      'poster',
      14,
    );
    pushSection(
      'upcoming',
      'Em breve — Lançamentos futuros',
      'Títulos ainda não lançados (ative o alerta para ser avisado quando houver fonte)',
      'poster',
      14,
    );

    const payload = {
      hero,
      sections,
      generatedAt: new Date().toISOString(),
      region,
      releaseWindowDays,
    };
    globalCache.set(cacheKey, payload, 180);
    return payload;
  }

  async getSectionPage(
    sectionId: string,
    page = 1,
    limit = 24,
    adFreeOnly = false,
    region = 'BR',
    releaseWindowDays: 7 | 30 | 90 = 90,
  ): Promise<{ sectionId: string; items: MediaItem[]; page: number; limit: number; total: number; hasMore: boolean }> {
    await this.ensureHydrated();
    const pools = this.buildSectionPools(adFreeOnly, region, releaseWindowDays);
    const list = (pools as Record<string, MediaItem[]>)[sectionId] || [];
    const safePage = Math.max(1, page);
    const safeLimit = Math.max(1, Math.min(60, limit));
    const start = (safePage - 1) * safeLimit;
    const items = list.slice(start, start + safeLimit);
    return {
      sectionId,
      items,
      page: safePage,
      limit: safeLimit,
      total: list.length,
      hasMore: start + safeLimit < list.length,
    };
  }

  async getCategoryCatalog(
    category: 'movies' | 'series' | 'animes' | 'documentaries' | 'playable',
    subfilter?: string,
  ): Promise<MediaItem[]> {
    await this.ensureHydrated();
    const all = catalogStore.getAllItems();
    if (category === 'playable') {
      return all.filter((i) => i.isPlayable && !i.isUpcoming && i.contentKind !== 'trailer');
    }
    if (category === 'movies') {
      return all.filter((i) => i.mediaType === 'movie' || i.mediaType === 'short');
    }
    if (category === 'series') {
      return all.filter((i) => i.mediaType === 'series');
    }
    if (category === 'animes') {
      const list = all.filter((i) => i.mediaType === 'anime');
      if (subfilter === 'upcoming') return list.filter((i) => i.isUpcoming);
      if (subfilter === 'airing' || subfilter === 'season') return list.filter((i) => !i.isUpcoming);
      return list;
    }
    if (category === 'documentaries') {
      return all.filter((i) => i.mediaType === 'documentary');
    }
    return all;
  }

  async getSearchSuggestions(query: string, mode: 'watch_now' | 'full_catalog' = 'full_catalog'): Promise<
    { id: string; title: string; year?: number; mediaType: string; isPlayable: boolean; providerName: string }[]
  > {
    await this.ensureHydrated();
    const normQuery = normalizeStr(query);
    if (normQuery.length < 2) return [];
    const expanded = expandQueryTerms(normQuery);
    const all = catalogStore.getAllItems();

    return all
      .filter((i) => (mode === 'watch_now' ? i.isPlayable && !i.isUpcoming : true))
      .map((item) => ({ item, score: computeFuzzyMatchScore(item, normQuery, expanded) }))
      .filter((x) => x.score >= 20)
      .sort((a, b) => b.score + (b.item.isPlayable ? 12 : 0) - (a.score + (a.item.isPlayable ? 12 : 0)))
      .slice(0, 8)
      .map(({ item }) => ({
        id: item.id,
        title: item.title,
        year: item.year,
        mediaType: item.mediaType,
        isPlayable: item.isPlayable,
        providerName: item.providerName,
      }));
  }

  async search(filters: SearchFilters): Promise<{
    items: MediaItem[];
    total: number;
    page: number;
    hasMore: boolean;
    providersQueried: string[];
  }> {
    await this.ensureHydrated();
    const query = (filters.query || '').trim();
    const normQuery = normalizeStr(query);
    const expandedTerms = expandQueryTerms(normQuery);
    const providersQueried: string[] = [];
    const effectivePlayableOnly = Boolean(filters.playableOnly || filters.mode === 'watch_now');

    // Start from persistent deduplicated catalog
    let rawItems = [...catalogStore.getAllItems()];

    if (query.length >= 2) {
      const tasks: Promise<MediaItem[]>[] = [];
      const addTask = (id: string, fn: () => Promise<MediaItem[]>) => {
        if (filters.providerId && filters.providerId !== 'all' && filters.providerId !== id) return;
        providersQueried.push(id);
        tasks.push(fn().catch(() => []));
      };

      addTask('internet_archive', () => this.internetArchive.search(query, 14, 1));
      addTask('library_of_congress', () => this.libraryOfCongress.search(query, 10, 1));
      addTask('peertube', () => this.peertube.search(query, 12));
      addTask('nasa', () => this.nasa.search(query, 10, 1));
      addTask('wikimedia_commons', () => this.wikimedia.search(query, 10, 1));
      if (!filters.adFreeOnly) {
        addTask('dailymotion', () => this.dailymotion.search(query, 8, 1));
      }
      if (!effectivePlayableOnly) {
        addTask('tvmaze', () => this.tvmaze.search(query, 12));
        addTask('anilist', () => this.anilist.search(query, 12));
        addTask('tmdb', () => this.tmdb.search(query, 12, 1));
      }

      const settled = await Promise.all(tasks);
      const liveHits = settled.flat();
      if (liveHits.length > 0) {
        // Persist live discoveries idempotently so subsequent searches are instant
        catalogStore.upsertBatch(liveHits);
        rawItems = deduplicateMedia([...liveHits, ...rawItems]);
      }
    } else {
      providersQueried.push('internet_archive', 'peertube', 'nasa', 'wikimedia_commons', 'tvmaze', 'anilist');
    }

    const normGenre = filters.genre ? normalizeStr(filters.genre) : '';
    const normLang = filters.language ? normalizeStr(filters.language) : '';

    const scored = rawItems
      .filter((item) => {
        if (filters.mediaType && filters.mediaType !== 'all' && item.mediaType !== filters.mediaType) return false;
        if (filters.freeOnly && !item.isFree) return false;
        // Strict Etapa 3 rule: adFreeOnly excludes both confirmed ads AND unknown-ad sources
        if (filters.adFreeOnly && (item.hasAds || item.hasUnknownAds)) return false;
        if (effectivePlayableOnly && (!item.isPlayable || item.isUpcoming || item.contentKind === 'trailer')) return false;
        if (filters.providerId && filters.providerId !== 'all' && item.providerId !== filters.providerId) return false;
        if (filters.yearFrom && (!item.year || item.year < filters.yearFrom)) return false;
        if (filters.yearTo && (!item.year || item.year > filters.yearTo)) return false;
        if (filters.minRating && (!item.rating || item.rating < filters.minRating)) return false;
        if (filters.maxDuration && item.durationMinutes && item.durationMinutes > filters.maxDuration) return false;
        if (filters.releaseWindowDays && !isWithinReleaseWindow(item.releaseDate, filters.releaseWindowDays)) return false;
        if (normGenre && !item.genres.some((g) => normalizeStr(g).includes(normGenre))) return false;
        if (normLang) {
          const matchesLang =
            item.languages.some((l) => normalizeStr(l).startsWith(normLang)) ||
            (normLang === 'pt' && (item.hasPortugueseAudio || item.hasPortugueseSubtitles));
          if (!matchesLang) return false;
        }
        return true;
      })
      .map((item) => {
        const fuzzy = normQuery ? computeFuzzyMatchScore(item, normQuery, expandedTerms) : 25;
        return { item, fuzzy };
      })
      .filter((entry) => (normQuery ? entry.fuzzy >= 14 : true));

    scored.sort((a, b) => {
      const aPlay = a.item.isPlayable ? 18 : 0;
      const bPlay = b.item.isPlayable ? 18 : 0;
      const aRegion = filters.region && a.item.territory === filters.region ? 6 : 0;
      const bRegion = filters.region && b.item.territory === filters.region ? 6 : 0;
      const aRate = a.item.rating || 6;
      const bRate = b.item.rating || 6;
      return b.fuzzy + bPlay + bRegion + bRate - (a.fuzzy + aPlay + aRegion + aRate);
    });

    const page = Math.max(1, filters.page || 1);
    const limit = Math.max(1, Math.min(80, filters.limit || 36));
    const start = (page - 1) * limit;
    const paged = scored.slice(start, start + limit).map((x) => x.item);

    return {
      items: paged,
      total: scored.length,
      page,
      hasMore: start + limit < scored.length,
      providersQueried,
    };
  }

  /**
   * Source Resolver: resolves full media details, supports episode deep-links,
   * enriches via OMDb when IMDb ID exists, discovers cross-provider open streams,
   * ranks sources, and updates catalogStore with verified state.
   */
  async getMediaDetails(
    canonicalId: string,
    weights: SourceRankingWeights = DEFAULT_SOURCE_WEIGHTS,
    preferredLang = 'pt-BR',
  ): Promise<MediaDetails | null> {
    // Support direct episode card deep link: ia-ep:<archiveId>:<season>:<episode>
    let targetId = canonicalId;
    let requestedEpisodeId: string | null = null;
    if (canonicalId.startsWith('ia-ep:')) {
      const parts = canonicalId.split(':');
      if (parts.length >= 2) {
        requestedEpisodeId = canonicalId;
        targetId = `ia:${parts[1]}`;
      }
    } else if (canonicalId.startsWith('tvmaze-ep:')) {
      const epCard = catalogStore.getRecentEpisodes().find((e) => e.id === canonicalId);
      if (epCard?.parentSeriesId) {
        targetId = epCard.parentSeriesId;
      }
    }

    const colonIdx = targetId.indexOf(':');
    if (colonIdx < 1) return null;
    const prefix = targetId.slice(0, colonIdx);
    const nativeId = targetId.slice(colonIdx + 1);

    let details: MediaDetails | null = null;
    if (prefix === 'ia') {
      details = await this.internetArchive.getDetails(nativeId);
    } else if (prefix === 'wm') {
      details = await this.wikimedia.getDetails(nativeId);
    } else if (prefix === 'pt') {
      details = await this.peertube.getDetails(nativeId);
    } else if (prefix === 'nasa') {
      details = await this.nasa.getDetails(nativeId);
    } else if (prefix === 'loc') {
      details = await this.libraryOfCongress.getDetails(nativeId);
    } else if (prefix === 'dm') {
      details = await this.dailymotion.getDetails(nativeId);
    } else if (prefix === 'tvmaze') {
      details = await this.tvmaze.getDetails(nativeId);
    } else if (prefix === 'anilist') {
      details = await this.anilist.getDetails(nativeId);
    } else if (prefix === 'kitsu') {
      details = await this.kitsu.getDetails(nativeId);
    } else if (prefix === 'shikimori') {
      details = await this.shikimori.getDetails(nativeId);
    } else if (prefix === 'cinemeta') {
      details = await this.cinemeta.getDetails(nativeId);
    } else if (prefix === 'kinocheck') {
      details = await this.kinocheck.getDetails(nativeId);
    } else if (prefix === 'tmdb') {
      details = await this.tmdb.getDetails(nativeId);
    } else {
      // Fallback to persisted catalog item (Ancine, Wikidata, IMDb Datasets, Trakt)
      const cached = catalogStore.getById(targetId);
      if (cached) {
        if (cached.externalIds.imdbId) {
          const cm = await this.cinemeta
            .getDetails(`${cached.mediaType === 'series' ? 'series' : 'movie'}:${cached.externalIds.imdbId}`)
            .catch(() => null);
          if (cm) {
            details = { ...cm, ...cached, cast: cm.cast, seasons: cm.seasons, trailers: cm.trailers, sources: cm.sources, similar: [] };
          }
        }
        if (!details) {
          details = { ...cached, cast: [], trailers: [], sources: [], similar: [] };
        }
      }
    }

    if (!details) return null;

    // 1) Local IMDb Datasets enrichment (zero network latency)
    if (details.externalIds.imdbId) {
      const ds = this.imdbDatasets.getByImdbId(details.externalIds.imdbId);
      if (ds) {
        if (!details.rating) {
          details.rating = ds.averageRating;
          details.ratingSource = 'IMDb Datasets';
        }
        if (!details.totalEpisodes && ds.episodeCount) details.totalEpisodes = ds.episodeCount;
        details.provenance = Array.from(new Set([...details.provenance, 'IMDb Datasets']));
      }
    }

    // 2) Parallel on-demand detail enrichments (ONLY on title open, NEVER on catalog grid!)
    const enrichTasks = await Promise.allSettled([
      details.externalIds.imdbId ? this.omdb.enrichByImdbId(details.externalIds.imdbId) : Promise.resolve(null),
      this.wikidata.enrichByExternalIds({
        imdbId: details.externalIds.imdbId,
        tmdbId: details.externalIds.tmdbId,
        tvmazeId: details.externalIds.tvmazeId,
      }),
      // Availability APIs called strictly here on detail open (Watchmode -> fallback Streaming Availability)
      details.mediaType === 'movie' || details.mediaType === 'series'
        ? this.watchmode.getAvailabilityForTitle({
            imdbId: details.externalIds.imdbId,
            tmdbId: details.externalIds.tmdbId,
            title: details.title,
            region: 'BR',
          })
        : Promise.resolve([]),
      details.mediaType === 'movie' || details.mediaType === 'series'
        ? this.streamingAvailability.getAvailabilityForTitle({
            imdbId: details.externalIds.imdbId,
            tmdbId: details.externalIds.tmdbId,
            mediaType: details.mediaType === 'series' ? 'series' : 'movie',
            country: 'br',
          })
        : Promise.resolve([]),
      // KinoCheck official trailer by TMDB ID when keyed
      details.externalIds.tmdbId && (details.mediaType === 'movie' || details.mediaType === 'series')
        ? this.kinocheck.getTrailerByTmdbId(details.externalIds.tmdbId, details.mediaType === 'series' ? 'series' : 'movie')
        : Promise.resolve([]),
      // Fanart.tv HD logos & banners when keyed
      (details.externalIds.tmdbId || details.externalIds.imdbId) && (details.mediaType === 'movie' || details.mediaType === 'series')
        ? this.fanart.getArtwork({
            mediaType: details.mediaType === 'series' ? 'series' : 'movie',
            tmdbId: details.externalIds.tmdbId,
            imdbId: details.externalIds.imdbId,
          })
        : Promise.resolve(null),
    ]);

    const omdbInfo = enrichTasks[0].status === 'fulfilled' ? enrichTasks[0].value : null;
    if (omdbInfo) {
      if (!details.awards && omdbInfo.awards) details.awards = omdbInfo.awards;
      if (!details.director && omdbInfo.director) details.director = omdbInfo.director;
      if (!details.ageRating && omdbInfo.rated) details.ageRating = omdbInfo.rated;
      if (!details.rating && omdbInfo.imdbRating) {
        details.rating = omdbInfo.imdbRating;
        details.ratingSource = 'IMDb (OMDb)';
      }
      details.provenance = Array.from(new Set([...details.provenance, 'OMDb']));
    }

    const wdInfo = enrichTasks[1].status === 'fulfilled' ? enrichTasks[1].value : null;
    if (wdInfo) {
      details.externalIds = {
        ...details.externalIds,
        wikidataId: wdInfo.wikidataId || details.externalIds.wikidataId,
        imdbId: details.externalIds.imdbId || wdInfo.imdbId,
        tmdbId: details.externalIds.tmdbId || wdInfo.tmdbId,
        tvmazeId: details.externalIds.tvmazeId || wdInfo.tvmazeId,
      };
      if (!details.awards && wdInfo.awards.length > 0) details.awards = wdInfo.awards.join(' · ');
      if (wdInfo.publicDomain) details.publicDomainVerified = true;
      details.provenance = Array.from(new Set([...details.provenance, 'Wikidata']));
    }

    const wmOffers = enrichTasks[2].status === 'fulfilled' ? enrichTasks[2].value : [];
    const saOffers = enrichTasks[3].status === 'fulfilled' ? enrichTasks[3].value : [];
    const combinedOffers = wmOffers.length > 0 ? wmOffers : saOffers;
    if (combinedOffers.length > 0) {
      const existing = details.externalWatchProviders || [];
      const seenOffer = new Set(existing.map((e) => `${e.name.toLowerCase()}:${e.type}`));
      const merged = [...existing];
      for (const offer of combinedOffers) {
        const key = `${offer.name.toLowerCase()}:${offer.type}`;
        if (!seenOffer.has(key)) {
          seenOffer.add(key);
          merged.push({ name: offer.name, type: offer.type, url: offer.url });
        }
      }
      details.externalWatchProviders = merged;
      details.provenance = Array.from(new Set([...details.provenance, combinedOffers[0].provider]));
    }

    const kcTrailers = enrichTasks[4].status === 'fulfilled' ? enrichTasks[4].value : [];
    if (kcTrailers.length > 0) {
      const existingUrls = new Set(details.trailers.map((t) => t.embedUrl));
      for (const tr of kcTrailers) {
        if (!existingUrls.has(tr.embedUrl)) details.trailers.push(tr);
      }
      details.hasTrailer = details.trailers.length > 0;
      details.provenance = Array.from(new Set([...details.provenance, 'KinoCheck']));
    }

    const fanartArt = enrichTasks[5].status === 'fulfilled' ? enrichTasks[5].value : null;
    if (fanartArt) {
      if (fanartArt.logoUrl) details.logoUrl = fanartArt.logoUrl;
      if (fanartArt.bannerUrl) details.bannerUrl = fanartArt.bannerUrl;
      if (!details.backdropUrl && fanartArt.backdropUrl) details.backdropUrl = fanartArt.backdropUrl;
      details.provenance = Array.from(new Set([...details.provenance, 'Fanart.tv']));
    }

    let allSources = [...details.sources];
    if (details.mediaType === 'movie' && prefix !== 'ia' && details.year) {
      try {
        const candidates = await this.internetArchive.search(details.originalTitle || details.title, 4);
        const exactMatch = candidates.find(
          (c) =>
            c.isPlayable &&
            c.year &&
            Math.abs(c.year - details!.year!) <= 1 &&
            normalizeStr(c.title).includes(normalizeStr(details!.originalTitle || details!.title).slice(0, 14)),
        );
        if (exactMatch?.externalIds.archiveId) {
          const extra = await this.internetArchive.getStreams(exactMatch.externalIds.archiveId);
          allSources = [...allSources, ...extra];
          if (extra.length > 0) {
            details.provenance = Array.from(new Set([...details.provenance, 'Internet Archive']));
          }
        }
      } catch {
        // non-blocking
      }
    }

    // OpenSubtitles pt-BR fallback for Internet Archive / NASA / Library of Congress videos without pt-BR captions
    if (
      allSources.length > 0 &&
      (prefix === 'ia' || prefix === 'nasa' || prefix === 'loc') &&
      !allSources.some((s) => s.subtitles.some((sub) => sub.language.toLowerCase().startsWith('pt')))
    ) {
      const ptSubs = await this.openSubtitles
        .findPortugueseSubtitles({
          imdbId: details.externalIds.imdbId,
          title: details.originalTitle || details.title,
          year: details.year,
        })
        .catch(() => []);
      if (ptSubs.length > 0) {
        allSources = allSources.map((s) => ({
          ...s,
          subtitled: true,
          subtitles: [...ptSubs, ...s.subtitles],
        }));
        details.hasPortugueseSubtitles = true;
        details.provenance = Array.from(new Set([...details.provenance, 'OpenSubtitles']));
      }
    }

    // If a specific playable episode was requested, prioritize its sources
    if (requestedEpisodeId && details.seasons) {
      for (const season of details.seasons) {
        const matchedEp = season.episodes.find((ep) => ep.id === requestedEpisodeId);
        if (matchedEp?.sources && matchedEp.sources.length > 0) {
          allSources = matchedEp.sources;
          break;
        }
      }
    }

    const ranked = rankSources(allSources, weights, preferredLang);
    details.sources = ranked;
    details.isPlayable = ranked.length > 0;
    details.lastVerifiedAt = new Date().toISOString();
    if (ranked.length > 0) {
      details.availability = ranked.some((s) => !s.hasAds) ? 'free_ad_free' : 'free_with_ads';
    } else if (details.availability === 'free_ad_free') {
      details.availability = 'no_source';
    }

    // Keep persistent catalog updated with verified metadata & series completeness
    catalogStore.upsertBatch([details]);

    // Populate real similar titles from persistent catalog
    try {
      const pool = await this.getCategoryCatalog(
        details.mediaType === 'anime'
          ? 'animes'
          : details.mediaType === 'series'
            ? 'series'
            : details.mediaType === 'documentary'
              ? 'documentaries'
              : 'movies',
      );
      const genreSet = new Set(details.genres.map(normalizeStr));
      details.similar = pool
        .filter((i) => i.id !== details!.id)
        .sort((a, b) => {
          const aMatch = a.genres.filter((g) => genreSet.has(normalizeStr(g))).length;
          const bMatch = b.genres.filter((g) => genreSet.has(normalizeStr(g))).length;
          return bMatch + (b.isPlayable ? 2 : 0) - (aMatch + (a.isPlayable ? 2 : 0));
        })
        .slice(0, 8);
    } catch {
      details.similar = [];
    }

    return details;
  }

  async validateStreamUrl(url: string) {
    return defaultValidateStream(url);
  }

  async getCalendar(): Promise<CalendarEvent[]> {
    const cacheKey = 'calendar:combined';
    return globalCache.getOrSetSWR(cacheKey, 1800, async () => {
      const [tvCal, animeCal, traktCal] = await Promise.allSettled([
        this.tvmaze.getCalendar(),
        this.anilist.getCalendar(),
        this.trakt.getCalendar(7),
      ]);

      return [
        ...(tvCal.status === 'fulfilled' ? tvCal.value : []),
        ...(animeCal.status === 'fulfilled' ? animeCal.value : []),
        ...(traktCal.status === 'fulfilled' ? traktCal.value : []),
      ].sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`));
    });
  }

  async getLiveChannels(filters: {
    country?: string;
    category?: string;
    language?: string;
    q?: string;
    limit?: number;
  } = {}): Promise<LiveTvCatalogResponse> {
    return this.iptvOrg.getLiveChannels(filters);
  }

  getSourcesHealth(): SourcesHealthResponse {
    const KEY_ENV_MAP: Record<string, string> = {
      tmdb: 'TMDB_API_KEY',
      omdb: 'OMDB_API_KEY',
      trakt: 'TRAKT_CLIENT_ID',
      kinocheck: 'KINOCHECK_API_KEY',
      watchmode: 'WATCHMODE_API_KEY',
      streaming_availability: 'STREAMING_AVAILABILITY_KEY',
      opensubtitles: 'OPENSUBTITLES_API_KEY',
      fanart: 'FANART_API_KEY',
    };
    const VIDEO_IDS = new Set([
      'internet_archive',
      'peertube',
      'nasa',
      'wikimedia_commons',
      'library_of_congress',
      'iptv_org',
      'dailymotion',
    ]);

    const summaries = this.getProvidersSummary();
    const sources: SourceHealthEntry[] = summaries.map(({ manifest, health }) => {
      let status: SourceHealthEntry['status'] = 'active';
      if (health.status === 'needs_key') status = 'standby';
      else if (health.status === 'offline') status = 'error';
      else if (health.status === 'degraded') status = 'degraded';
      else if (health.status === 'disabled') status = 'disabled';

      const category: SourceHealthEntry['category'] = manifest.requiresKey
        ? 'optional_keyed'
        : VIDEO_IDS.has(manifest.id)
          ? 'video'
          : 'catalog';

      return {
        id: manifest.id,
        name: manifest.name,
        category,
        status,
        requiresKey: manifest.requiresKey,
        keyEnvVar: KEY_ENV_MAP[manifest.id],
        keyConfigured: manifest.keyConfigured,
        cacheTtlSeconds: manifest.cacheTtlSeconds,
        catalogCount: health.catalogCount,
        playableCount: health.validSourceCount,
        avgResponseMs: health.avgResponseMs,
        lastSyncAt: health.lastSyncAt,
        lastError: health.lastError,
        attributionRequired: manifest.attributionRequired,
      };
    });

    const active = sources.filter((s) => s.status === 'active').length;
    const standby = sources.filter((s) => s.status === 'standby').length;
    const error = sources.filter((s) => s.status === 'error' || s.status === 'degraded').length;

    return {
      status: error > 2 ? 'degraded' : 'ok',
      checkedAt: new Date().toISOString(),
      summary: { total: sources.length, active, standby, error },
      sources,
    };
  }

  async getRecommendations(req: RecommendationRequest): Promise<{ items: MediaItem[]; reason: string }> {
    await this.ensureHydrated();
    const pool = catalogStore.getAllItems();
    const watchedSet = new Set(req.watchedIds || []);
    const watchedGenres = new Set((req.watchedGenres || []).map(normalizeStr));

    const moodKeywords: Record<string, string[]> = {
      relax: ['comedia', 'animacao', 'documentario', 'familia'],
      thrill: ['suspense', 'terror', 'crime', 'acao'],
      think: ['documentario', 'ciencia', 'historia', 'ficcao'],
      laugh: ['comedia', 'animacao'],
      epic: ['acao', 'fantasia', 'ficcao', 'aventura'],
      classic: ['classicos', 'cinema independente', 'drama'],
      space: ['ciencia', 'espaco', 'ficcao', 'documentario'],
    };

    const targetMoodTerms = req.mood ? moodKeywords[req.mood] || [] : [];

    const scored = pool
      .filter((item) => {
        if (watchedSet.has(item.id)) return false;
        if (item.isUpcoming) return false;
        if (req.playableOnly && !item.isPlayable) return false;
        if (req.mediaType && req.mediaType !== 'all' && item.mediaType !== req.mediaType) return false;
        if (req.maxMinutes && item.durationMinutes && item.durationMinutes > req.maxMinutes) return false;
        if (req.genre && !item.genres.some((g) => normalizeStr(g).includes(normalizeStr(req.genre!)))) return false;
        if (req.company === 'family' && item.genres.some((g) => normalizeStr(g).includes('terror'))) return false;
        return true;
      })
      .map((item) => {
        let score = (item.rating || 6.5) * 4;
        if (item.isPlayable) score += 22;
        if (item.isFree && !item.hasAds && !item.hasUnknownAds) score += 10;

        for (const g of item.genres) {
          const ng = normalizeStr(g);
          if (watchedGenres.has(ng)) score += 14;
          if (targetMoodTerms.some((t) => ng.includes(t))) score += 18;
        }
        score += Math.random() * 6;
        return { item, score };
      })
      .sort((a, b) => b.score - a.score)
      .slice(0, 12)
      .map((x) => x.item);

    const reason = req.mood
      ? `Selecionado pelo motor local com base no humor "${req.mood}"${req.playableOnly ? ' e disponibilidade imediata' : ''}.`
      : watchedGenres.size > 0
        ? 'Baseado no seu histórico de gêneros e disponibilidade verificada.'
        : 'Curadoria algorítmica priorizando obras livres de anúncios e alta avaliação.';

    return { items: scored, reason };
  }

  getAdminOverview(activeWatchRooms: number): AdminOverview {
    const providers = this.getProvidersSummary();
    const stats = catalogStore.getStats();
    const mem = process.memoryUsage();
    const now = Date.now();

    return {
      totals: {
        totalUnique: stats.totalUnique,
        movies: stats.movies,
        series: stats.series,
        animes: stats.animes,
        documentaries: stats.documentaries,
        shorts: stats.shorts,
        episodes: stats.episodes,
        playable: stats.playable,
        fullPlayableWorks: stats.fullPlayableWorks,
        trailers: stats.trailers,
        withoutSource: stats.withoutSource,
        upcoming: stats.upcoming,
        freeItems: stats.freeItems,
        adFreeItems: stats.adFreeItems,
        activeSources: providers.reduce((acc, p) => acc + p.health.validSourceCount, 0),
        activeProviders: providers.filter((p) => p.health.status === 'online').length,
        erroredProviders: providers.filter((p) => p.health.status === 'offline' || p.health.status === 'degraded').length,
        activeWatchRooms,
        cacheEntries: globalCache.size(),
        cacheHitRate: globalCache.hitRate(),
      },
      system: {
        uptimeSeconds: Math.round((now - this.startedAt) / 1000),
        memoryRssMb: Math.round(mem.rss / 1024 / 1024),
        heapUsedMb: Math.round(mem.heapUsed / 1024 / 1024),
        nodeVersion: process.version,
        totalApiRequests: this.totalApiRequests,
        avgLatencyMs: this.totalApiRequests > 0 ? Math.round(this.totalApiLatencyMs / this.totalApiRequests) : 0,
        percentiles: computePercentiles(this.recentLatencies),
      },
      providers,
      syncStates: catalogStore.getAllSyncStates(),
      timeseries: this.hourlyStats,
      scheduledJobs: this.scheduledJobs.map((j) => ({
        ...j,
        nextRunAt: new Date(
          (j.lastRunAt ? new Date(j.lastRunAt).getTime() : now) + j.intervalHours * 3600_000,
        ).toISOString(),
      })),
      recentLogs: getAllRecentProviderLogs(),
    };
  }
}

export function deduplicateMedia(items: MediaItem[]): MediaItem[] {
  const seen = new Map<string, MediaItem>();
  for (const item of items) {
    const key = item.id;
    if (!seen.has(key)) {
      seen.set(key, item);
    }
  }
  return Array.from(seen.values());
}

export const providerEngine = new ProviderEngine();
