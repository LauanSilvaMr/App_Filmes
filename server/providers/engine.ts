import type {
  AdminOverview,
  CalendarEvent,
  HomeSection,
  MediaDetails,
  MediaItem,
  ProviderSummary,
  RecommendationRequest,
  ReleasesFeedResponse,
  ReleasesSection,
  ResolvedSource,
  SearchFilters,
  SourceHealthEntry,
  SourceRankingWeights,
  SourcesHealthResponse,
  StreamingAlert,
  WatchProviderOffer,
} from '../../src/shared/types.ts';
import { alertsStore } from '../lib/alertsStore.ts';
import {
  addProviderLog,
  getAllRecentProviderLogs,
  getProviderMetrics,
  globalCache,
  SOURCE_TTL_SECONDS,
} from '../lib/cache.ts';
import { catalogStore } from '../lib/catalogStore.ts';
import { AncineProvider } from './ancine.ts';
import { AniListJikanProvider } from './anilistJikan.ts';
import { AnimeOfflineDbProvider } from './animeOfflineDb.ts';
import { buildProviderHealth, defaultValidateStream } from './base.ts';
import { CinemetaProvider } from './cinemeta.ts';
import { EuropeanaProvider } from './europeana.ts';
import { FanartProvider } from './fanart.ts';
import { ImdbDatasetsProvider } from './imdbDatasets.ts';
import { InternetArchiveProvider } from './internetArchive.ts';
import { KinoCheckProvider } from './kinocheck.ts';
import { KitsuProvider } from './kitsu.ts';
import { LibraryOfCongressProvider } from './libraryOfCongress.ts';
import { MdbListProvider } from './mdblist.ts';
import { OpenSubtitlesProvider } from './openSubtitles.ts';
import { PeerTubeProvider } from './peertube.ts';
import { ShikimoriProvider } from './shikimori.ts';
import { SimklProvider } from './simkl.ts';
import { StreamingAvailabilityProvider } from './streamingAvailability.ts';
import { OmdbProvider, TmdbProvider } from './tmdbOmdb.ts';
import { TraktProvider } from './trakt.ts';
import { TvMazeProvider } from './tvmaze.ts';
import { VimeoProvider } from './vimeo.ts';
import { WatchmodeProvider } from './watchmode.ts';
import { WikidataProvider } from './wikidata.ts';
import { WikipediaPtProvider } from './wikipediaPt.ts';
import { YouTubeProvider } from './youtube.ts';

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
  espaco: ['space', 'cosmos', 'scifi'],
  terror: ['horror', 'thriller'],
  comedia: ['comedy', 'humor'],
  animacao: ['animation', 'cartoon', 'anime'],
  acao: ['action', 'adventure'],
  aventura: ['adventure', 'action'],
  guerra: ['war', 'battle'],
  faroeste: ['western', 'cowboy'],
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
  const hayMeta = normalizeStr(
    [...item.genres, item.synopsis.slice(0, 180), item.providerName, item.parentSeriesTitle || ''].join(' '),
  );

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

function computeCountdownDays(releaseDate?: string): number | undefined {
  if (!releaseDate) return undefined;
  const parsed = Date.parse(releaseDate);
  if (!Number.isFinite(parsed)) return undefined;
  const diff = Math.ceil((parsed - Date.now()) / 86_400_000);
  return diff >= 0 && diff <= 365 ? diff : undefined;
}

function looksLikePortuguese(text?: string): boolean {
  if (!text || text.trim().length < 40) return false;
  return /[ãõçáéíóúâêô]|\b(filme|série|história|quando|sobre|entre|após|para|com|uma)\b/i.test(text);
}

function mergeWatchProviders(existing: WatchProviderOffer[] = [], incoming: WatchProviderOffer[] = []): WatchProviderOffer[] {
  const seen = new Map<string, WatchProviderOffer>();
  for (const offer of [...existing, ...incoming]) {
    if (!offer.name) continue;
    const key = `${offer.name.toLowerCase().trim()}:${offer.type}`;
    const prev = seen.get(key);
    if (!prev) {
      seen.set(key, offer);
    } else {
      seen.set(key, {
        ...prev,
        logo: prev.logo || offer.logo,
        deeplink: prev.deeplink || offer.deeplink,
        source: prev.source || offer.source,
      });
    }
  }
  return Array.from(seen.values());
}

function dedupeReleaseItems(items: MediaItem[], limit = 18): MediaItem[] {
  const byKey = new Map<string, MediaItem>();
  for (const item of items) {
    const extKey = item.externalIds.imdbId
      ? `imdb:${item.externalIds.imdbId}`
      : item.externalIds.tmdbId
        ? `tmdb:${item.mediaType}:${item.externalIds.tmdbId}`
        : item.externalIds.anilistId
          ? `al:${item.externalIds.anilistId}`
          : item.externalIds.simklId
            ? `simkl:${item.externalIds.simklId}`
            : `t:${normalizeStr(item.title)}:${item.year || ''}`;
    const existing = byKey.get(extKey);
    if (!existing) {
      byKey.set(extKey, item);
    } else {
      byKey.set(extKey, {
        ...existing,
        posterUrl: existing.posterUrl || item.posterUrl,
        backdropUrl: existing.backdropUrl || item.backdropUrl,
        releaseDate: existing.releaseDate || item.releaseDate,
        countdownDays: existing.countdownDays ?? item.countdownDays,
        leavingDate: existing.leavingDate || item.leavingDate,
        leavingService: existing.leavingService || item.leavingService,
        rating: existing.rating ?? item.rating,
        ratings: { ...(item.ratings || {}), ...(existing.ratings || {}) },
        watchProviders: mergeWatchProviders(existing.watchProviders, item.watchProviders),
        externalIds: { ...item.externalIds, ...existing.externalIds },
        provenance: Array.from(new Set([...existing.provenance, ...item.provenance])),
      });
    }
  }
  return Array.from(byKey.values()).slice(0, limit);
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
  // Vídeo completo legal (domínio público / Creative Commons — estritamente filmes/séries/animações)
  public readonly internetArchive = new InternetArchiveProvider();
  public readonly peertube = new PeerTubeProvider();
  public readonly libraryOfCongress = new LibraryOfCongressProvider();
  public readonly europeana = new EuropeanaProvider();
  public readonly vimeo = new VimeoProvider();

  // Catálogo, séries, animes & metadados (sem chave / com fallback em cascata)
  public readonly tvmaze = new TvMazeProvider();
  public readonly anilist = new AniListJikanProvider();
  public readonly kitsu = new KitsuProvider();
  public readonly shikimori = new ShikimoriProvider();
  public readonly animeOfflineDb = new AnimeOfflineDbProvider();
  public readonly cinemeta = new CinemetaProvider();
  public readonly wikidata = new WikidataProvider();
  public readonly wikipediaPt = new WikipediaPtProvider();
  public readonly imdbDatasets = new ImdbDatasetsProvider();
  public readonly ancine = new AncineProvider();
  public readonly simkl = new SimklProvider();

  // Trailers oficiais
  public readonly kinocheck = new KinoCheckProvider();
  public readonly youtube = new YouTubeProvider();

  // Lançamentos, disponibilidade e enriquecimento (chaves opcionais em standby no .env do servidor)
  public readonly tmdb = new TmdbProvider();
  public readonly omdb = new OmdbProvider();
  public readonly mdblist = new MdbListProvider();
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
  private providers12hTimer: NodeJS.Timeout | null = null;
  private dailyTimer: NodeJS.Timeout | null = null;

  private scheduledJobs = [
    {
      id: 'releases_hourly',
      name: 'Lançamentos, Calendários e Tendências (1h)',
      intervalHours: 1,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
    {
      id: 'providers_12h',
      name: 'Provedores de Streaming e Mudanças BR (12h)',
      intervalHours: 12,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
    {
      id: 'watch_alerts_daily',
      name: 'Alertas "Me avise quando chegar ao streaming" (24h)',
      intervalHours: 24,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
    {
      id: 'datasets_daily',
      name: 'Datasets Diários (IMDb, Ancine e Anime Offline DB) (24h)',
      intervalHours: 24,
      lastRunAt: null as string | null,
      status: 'idle' as 'idle' | 'running' | 'ok' | 'error',
    },
  ];

  private allProviders() {
    return [
      this.internetArchive,
      this.peertube,
      this.libraryOfCongress,
      this.europeana,
      this.vimeo,
      this.tvmaze,
      this.anilist,
      this.kitsu,
      this.shikimori,
      this.animeOfflineDb,
      this.cinemeta,
      this.wikidata,
      this.wikipediaPt,
      this.kinocheck,
      this.youtube,
      this.imdbDatasets,
      this.ancine,
      this.simkl,
      this.tmdb,
      this.omdb,
      this.mdblist,
      this.trakt,
      this.watchmode,
      this.streamingAvailability,
      this.openSubtitles,
      this.fanart,
    ];
  }

  async initializeAll(): Promise<void> {
    catalogStore.setExternalIdEnricher((item) => {
      if (item.mediaType !== 'anime') return item;
      const matched = this.animeOfflineDb.crossReference(item.externalIds, item.originalTitle || item.title);
      if (!matched.anilistId && !matched.malId && !matched.kitsuId) return item;
      return {
        ...item,
        externalIds: {
          ...item.externalIds,
          ...matched,
        },
      };
    });

    await Promise.allSettled(this.allProviders().map((p) => p.initialize()));
    this.recordTimeseriesPoint(0);

    // Non-blocking background catalog hydration
    this.bootstrapPromise = this.hydrateInitialCatalog().catch((err) => {
      console.error('Non-fatal initial catalog hydration error:', err);
    });

    // Cron horário (1h): lançamentos, calendários e tendências
    if (!this.hourlyTimer) {
      this.hourlyTimer = setInterval(() => {
        void this.runScheduledSync('releases_hourly');
      }, 3600_000);
      this.hourlyTimer.unref();
    }

    // Cron 12h: provedores BR e chegadas/saídas de catálogo
    if (!this.providers12hTimer) {
      this.providers12hTimer = setInterval(() => {
        void this.runScheduledSync('providers_12h');
      }, 12 * 3600_000);
      this.providers12hTimer.unref();
    }

    // Cron diário (24h): alertas + datasets
    if (!this.dailyTimer) {
      this.dailyTimer = setInterval(() => {
        void this.runScheduledSync('watch_alerts_daily');
        void this.runScheduledSync('datasets_daily');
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
      // Vídeo completo legal (estritamente ficção: filmes, séries clássicas e animações)
      this.internetArchive.getCatalog('blender_open', 8, 1),
      this.internetArchive.getTrending(24, 1),
      this.internetArchive.getCatalog('animation', 16, 1),
      this.internetArchive.getCatalog('classic_tv', 14, 1),
      this.internetArchive.getCatalog('brazilian', 14, 1),
      this.internetArchive.getCatalog('scifi', 14, 1),
      this.internetArchive.getCatalog('noir', 14, 1),
      this.peertube.getTrending(18, 1, '-views'),
      this.peertube.getTrending(14, 1, '-publishedAt'),
      this.libraryOfCongress.getCatalog('films', 14, 1),
      this.europeana.getCatalog('films', 12, 1),
      this.vimeo.getCatalog('films', 12, 1),
      // Catálogo, séries, animes & lançamentos
      this.tvmaze.getShowsPage(0, 36),
      this.anilist.getTrending(20, 1),
      this.anilist.getCurrentSeason(18),
      this.anilist.getCatalog('upcoming', 16, 1),
      this.cinemeta.getTopCatalog('movie', 20, 1),
      this.cinemeta.getTopCatalog('series', 20, 1),
      this.kinocheck.getLatestTrailers(18),
      this.ancine.getCatalog('br', 18),
      this.wikidata.getCatalog('public_domain', 12),
      this.simkl.getTrendingToday(20),
      this.simkl.getMovieReleasesCalendar(16),
      // Fontes de lançamentos com chave (executam somente se configuradas)
      this.tmdb.getNowPlayingBR(1, 20),
      this.tmdb.getUpcomingBR(1, 16),
      this.tmdb.getDigitalReleasesBR(16, 30),
      this.tmdb.getNewSeriesDiscover(16, 30),
      this.tmdb.getBrazilianCinema(16),
      this.tmdb.getTrending(16, 1),
      this.trakt.getTrending(16),
      this.trakt.getAnticipated(16),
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

    // Hydrate verified multi-episode public-domain series (Sherlock Holmes 1954, Bonanza)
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

    const tvEpisodesRes = await this.tvmaze.getRecentEpisodes(24).catch(() => []);
    catalogStore.upsertEpisodes([...playableEpisodeCards, ...tvEpisodesRes]);

    const stats = catalogStore.getStats();
    for (const p of this.allProviders()) {
      const m = p.getManifest();
      const cur = catalogStore.getSyncState(m.id);
      const imported = stats.byProvider[m.id]?.total || 0;
      catalogStore.updateSyncState(m.id, {
        page: Math.max(1, cur.page),
        lastRunAt: nowIso,
        nextRunAt: new Date(Date.now() + m.syncIntervalHours * 3600_000).toISOString(),
        totalImported: Math.max(cur.totalImported, imported),
        status: m.requiresKey && !m.keyConfigured ? 'needs_key' : imported > 0 ? 'ok' : cur.status,
      });
    }

    const job = this.scheduledJobs.find((j) => j.id === 'hourly_releases_calendar');
    if (job) {
      job.lastRunAt = nowIso;
      job.status = 'ok';
    }
    catalogStore.flushNow();
  }

  /**
   * Módulo LANÇAMENTOS — 9 seções sempre atualizadas (cache 1h).
   */
  async getReleasesFeed(region = 'BR'): Promise<ReleasesFeedResponse> {
    await this.ensureHydrated();
    const safeRegion = (region || 'BR').toUpperCase().slice(0, 4);
    const cacheKey = `releases:feed:${safeRegion}`;

    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.releases, async () => {
      const [
        tmdbNowPlaying,
        tmdbDigital,
        tmdbUpcoming,
        tmdbAiringToday,
        tmdbOnTheAir,
        traktAnticipated,
        traktUpcomingMovies,
        traktNewPremieres,
        simklTrending,
        simklMovies,
        simklTv,
        simklAnime,
        watchmodeReleases,
        saNewBR,
        saExpiringBR,
        anilistSeason,
        anilistAiring,
        tvmazeRecentEps,
      ] = await Promise.allSettled([
        this.tmdb.getNowPlayingBR(1, 18),
        this.tmdb.getDigitalReleasesBR(18, 21),
        this.tmdb.getUpcomingBR(1, 18),
        this.tmdb.getTvAiringToday(14),
        this.tmdb.getTvOnTheAir(14),
        this.trakt.getAnticipated(18),
        this.trakt.getUpcomingMoviesCalendar(45, 16),
        this.trakt.getNewSeriesPremieres(14, 16),
        this.simkl.getTrendingToday(20),
        this.simkl.getMovieReleasesCalendar(18),
        this.simkl.getTvCalendar(20),
        this.simkl.getAnimeCalendar(16),
        this.watchmode.getRecentStreamingReleases(18),
        this.streamingAvailability.getCatalogChangesBR('new', 16),
        this.streamingAvailability.getCatalogChangesBR('expiring', 16),
        this.anilist.getCurrentSeason(18),
        this.anilist.getAiringScheduleItems(7, 16),
        this.tvmaze.getRecentEpisodes(18),
      ]);

      const pick = (r: PromiseSettledResult<MediaItem[]>): MediaItem[] =>
        r.status === 'fulfilled' && Array.isArray(r.value) ? r.value : [];

      const allCatalog = catalogStore.getAllItems();
      const freshItemsToPersist: MediaItem[] = [
        ...pick(tmdbNowPlaying),
        ...pick(tmdbDigital),
        ...pick(tmdbUpcoming),
        ...pick(tmdbAiringToday),
        ...pick(tmdbOnTheAir),
        ...pick(traktAnticipated),
        ...pick(traktUpcomingMovies),
        ...pick(traktNewPremieres),
        ...pick(simklTrending),
        ...pick(simklMovies),
        ...pick(simklTv),
        ...pick(simklAnime),
        ...pick(watchmodeReleases),
        ...pick(saNewBR),
        ...pick(saExpiringBR),
        ...pick(anilistSeason),
      ];
      if (freshItemsToPersist.length > 0) {
        catalogStore.upsertBatch(freshItemsToPersist);
      }

      // 1) Nos cinemas agora (BR)
      const ancineRecent = allCatalog.filter((i) => i.providerId === 'ancine').slice(0, 12);
      const cinemetaTopMovies = allCatalog
        .filter((i) => i.providerId === 'cinemeta' && i.mediaType === 'movie' && (i.year || 0) >= new Date().getFullYear() - 1)
        .slice(0, 12);
      const inTheaters = dedupeReleaseItems(
        [...pick(tmdbNowPlaying), ...ancineRecent, ...cinemetaTopMovies],
        18,
      );

      // 2) Chegou no streaming esta semana
      const streamingWeekRaw = [
        ...pick(tmdbDigital),
        ...pick(watchmodeReleases),
        ...pick(saNewBR),
        ...allCatalog.filter((i) => i.providerId === 'cinemeta' && (i.year || 0) >= new Date().getFullYear() - 1).slice(0, 10),
      ];
      const streamingThisWeek = dedupeReleaseItems(streamingWeekRaw, 18);

      // 3) Em breve (com contagem regressiva em dias)
      const comingSoonRaw = [
        ...pick(tmdbUpcoming),
        ...pick(traktUpcomingMovies),
        ...pick(simklMovies),
        ...allCatalog.filter((i) => i.isUpcoming === true),
      ].map((item) => ({
        ...item,
        isUpcoming: true,
        countdownDays: item.countdownDays ?? computeCountdownDays(item.releaseDate),
      }));
      const comingSoon = dedupeReleaseItems(
        comingSoonRaw.sort((a, b) => (a.countdownDays ?? 999) - (b.countdownDays ?? 999)),
        18,
      );

      // 4) Novos episódios hoje / esta semana
      const newEpisodes = dedupeReleaseItems(
        [
          ...pick(tmdbAiringToday),
          ...pick(tvmazeRecentEps),
          ...pick(simklTv),
          ...pick(anilistAiring),
          ...pick(tmdbOnTheAir),
        ],
        20,
      );

      // 5) Estreias de séries
      const simklSeriesPremieres = pick(simklTv).filter((i) => !i.episodeBadge || i.episodeBadge.startsWith('T01'));
      const tvmazeRecentSeries = allCatalog
        .filter((i) => i.providerId === 'tvmaze' && i.mediaType === 'series' && (i.year || 0) >= new Date().getFullYear() - 1)
        .slice(0, 12);
      const seriesPremieres = dedupeReleaseItems(
        [...pick(traktNewPremieres), ...simklSeriesPremieres, ...pick(tmdbOnTheAir), ...tvmazeRecentSeries],
        18,
      );

      // 6) Mais aguardados (Trakt anticipated)
      const traktAntList = pick(traktAnticipated);
      const mostAnticipated = dedupeReleaseItems(
        traktAntList.length > 0
          ? traktAntList
          : [...comingSoon.slice(0, 8), ...allCatalog.filter((i) => i.mediaType === 'anime' && i.isUpcoming).slice(0, 8)],
        18,
      );

      // 7) Em alta no Simkl (seção citando Simkl explicitamente)
      const simklTrendingItems = dedupeReleaseItems(pick(simklTrending), 20);

      // 8) Animes da temporada
      const seasonAnimes = dedupeReleaseItems(
        [...pick(anilistSeason), ...pick(simklAnime), ...pick(anilistAiring)],
        18,
      );

      // 9) Vai sair do catálogo (avisos de saída)
      const leavingSoon = dedupeReleaseItems(pick(saExpiringBR), 16);

      const sections: ReleasesSection[] = [
        {
          id: 'in_theaters_br',
          title: 'Nos cinemas agora (BR)',
          subtitle: 'Estreias e filmes em cartaz no Brasil (TMDB region=BR & Ancine)',
          items: inTheaters,
          sourceAttribution: 'TMDB (region=BR) • Ancine (dados.gov.br)',
          emptyHint: !this.tmdb.getManifest().keyConfigured
            ? 'Configure TMDB_API_KEY no servidor para obter a lista completa de cartaz BR em tempo real.'
            : undefined,
        },
        {
          id: 'streaming_this_week',
          title: 'Chegou no streaming esta semana',
          subtitle: 'Lançamentos digitais e novidades recém-adicionadas aos catálogos de streaming no BR',
          items: streamingThisWeek,
          sourceAttribution: 'TMDB • Watchmode • Streaming Availability',
          emptyHint:
            streamingThisWeek.length === 0
              ? 'Configure TMDB_API_KEY, WATCHMODE_API_KEY ou STREAMING_AVAILABILITY_KEY para acompanhar chegadas semanais.'
              : undefined,
        },
        {
          id: 'coming_soon',
          title: 'Em breve',
          subtitle: 'Próximas estreias de cinema e digital com contagem regressiva de dias',
          items: comingSoon,
          sourceAttribution: 'TMDB • Trakt • Simkl',
        },
        {
          id: 'new_episodes',
          title: 'Novos episódios hoje / esta semana',
          subtitle: 'Grade diária e semanal de séries e animes com novos capítulos no ar',
          items: newEpisodes,
          sourceAttribution: 'TVMaze • TMDB • Simkl • AniList',
        },
        {
          id: 'series_premieres',
          title: 'Estreias de séries',
          subtitle: 'Novas séries e primeiras temporadas chegando às telas',
          items: seriesPremieres,
          sourceAttribution: 'Trakt • Simkl • TMDB • TVMaze',
        },
        {
          id: 'most_anticipated',
          title: 'Mais aguardados',
          subtitle: 'Os filmes e séries com maior expectativa da comunidade global',
          items: mostAnticipated,
          sourceAttribution: traktAntList.length > 0 ? 'Trakt (anticipated)' : 'Trakt (standby) • Simkl • AniList',
          emptyHint: !this.trakt.getManifest().keyConfigured
            ? 'Defina TRAKT_CLIENT_ID no servidor para ativar o ranking oficial Trakt Anticipated.'
            : undefined,
        },
        {
          id: 'simkl_trending',
          title: 'Em alta no Simkl',
          subtitle: 'Ranking diário de tendências globais em cinema, séries e animes — dados por Simkl',
          items: simklTrendingItems,
          sourceAttribution: 'Simkl (data.simkl.in)',
        },
        {
          id: 'season_animes',
          title: 'Animes da temporada',
          subtitle: 'Temporada atual em exibição e calendário de episódios (AniList & Simkl)',
          items: seasonAnimes,
          sourceAttribution: 'AniList (fallback Jikan/Kitsu/Shikimori) • Simkl',
        },
        {
          id: 'leaving_soon',
          title: 'Vai sair do catálogo',
          subtitle: 'Avisos de títulos com remoção programada nos serviços de streaming no Brasil',
          items: leavingSoon,
          sourceAttribution: 'Streaming Availability (BR)',
          emptyHint: !this.streamingAvailability.getManifest().keyConfigured
            ? 'Configure STREAMING_AVAILABILITY_KEY no servidor para receber avisos de títulos saindo dos catálogos BR.'
            : 'Nenhum título com saída iminente reportada hoje no Brasil.',
        },
      ];

      return {
        generatedAt: new Date().toISOString(),
        region: safeRegion,
        sections,
      };
    });
  }

  /**
   * Verifica todos os alertas ativos ("Me avise quando chegar ao streaming") contra provedores BR.
   * Chamado pelo job diário e também sob demanda via POST /api/v1/alerts/check.
   */
  async checkStreamingAlerts(): Promise<{ checked: number; newlyAvailable: StreamingAlert[] }> {
    const watching = alertsStore.getWatchingAlerts();
    const newlyAvailable: StreamingAlert[] = [];

    for (const alert of watching) {
      const mediaType: 'movie' | 'tv' = alert.mediaType === 'series' || alert.mediaType === 'anime' ? 'tv' : 'movie';
      const [tmdbProviders, wmOffers, saOffers] = await Promise.allSettled([
        alert.externalIds.tmdbId
          ? this.tmdb.getWatchProvidersBR(mediaType, alert.externalIds.tmdbId)
          : Promise.resolve([]),
        this.watchmode.getAvailabilityForTitle({
          imdbId: alert.externalIds.imdbId,
          tmdbId: alert.externalIds.tmdbId,
          title: alert.title,
          region: alert.region || 'BR',
        }),
        this.streamingAvailability.getAvailabilityForTitle({
          imdbId: alert.externalIds.imdbId,
          tmdbId: alert.externalIds.tmdbId,
          mediaType: mediaType === 'tv' ? 'series' : 'movie',
          country: (alert.region || 'br').toLowerCase(),
        }),
      ]);

      const merged = mergeWatchProviders(
        tmdbProviders.status === 'fulfilled' ? tmdbProviders.value : [],
        [
          ...(wmOffers.status === 'fulfilled'
            ? wmOffers.value.map((o) => ({
                name: o.name,
                type: o.type,
                deeplink: o.url,
                region: alert.region || 'BR',
                source: o.provider,
              }))
            : []),
          ...(saOffers.status === 'fulfilled'
            ? saOffers.value.map((o) => ({
                name: o.name,
                logo: o.logo,
                type: o.type,
                deeplink: o.url,
                region: alert.region || 'BR',
                source: o.provider,
              }))
            : []),
        ],
      );

      if (merged.length > 0) {
        const updated = alertsStore.markAvailable(alert.id, merged);
        if (updated) newlyAvailable.push(updated);
      } else {
        alertsStore.touchChecked(alert.id);
      }
    }

    return { checked: watching.length, newlyAvailable };
  }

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
    const targetIds =
      providerId && providerId !== 'all'
        ? [providerId]
        : ['internet_archive', 'peertube', 'library_of_congress', 'europeana', 'vimeo', 'tvmaze', 'anilist', 'simkl', 'tmdb'];

    let totalInserted = 0;
    let totalUpdated = 0;
    let episodesAdded = 0;
    const providersSynced: { providerId: string; pageFetched: number; inserted: number; updated: number; status: string; error?: string }[] = [];

    const safePages = Math.max(1, Math.min(3, pagesToFetch));

    for (const pid of targetIds) {
      const st = catalogStore.getSyncState(pid);
      let nextPage = typeof resetToPage === 'number' && resetToPage >= 1 ? resetToPage : Math.max(1, st.page + 1);
      if (nextPage > 15) nextPage = 1;

      const providerObj = this.allProviders().find((p) => p.id === pid);
      const manifest = providerObj?.getManifest();
      if (manifest?.requiresKey && !manifest.keyConfigured) {
        catalogStore.updateSyncState(pid, { status: 'needs_key', lastError: 'Chave de API não configurada.' });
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
              this.internetArchive.getCatalog('animation', 16, pNum),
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
          } else if (pid === 'library_of_congress') {
            batch = await this.libraryOfCongress.getCatalog('films', 16, pNum);
          } else if (pid === 'europeana') {
            batch = await this.europeana.getCatalog('films', 14, pNum);
          } else if (pid === 'vimeo') {
            batch = await this.vimeo.getCatalog('films', 14, pNum);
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
          } else if (pid === 'simkl') {
            const [r1, r2] = await Promise.allSettled([
              this.simkl.getTrendingToday(20),
              this.simkl.getMovieReleasesCalendar(16),
            ]);
            batch = [
              ...(r1.status === 'fulfilled' ? r1.value : []),
              ...(r2.status === 'fulfilled' ? r2.value : []),
            ];
          } else if (pid === 'tmdb') {
            const [r1, r2, r3] = await Promise.allSettled([
              this.tmdb.getNowPlayingBR(pNum, 20),
              this.tmdb.getUpcomingBR(pNum, 20),
              this.tmdb.getDigitalReleasesBR(20, 21),
            ]);
            batch = [
              ...(r1.status === 'fulfilled' ? r1.value : []),
              ...(r2.status === 'fulfilled' ? r2.value : []),
              ...(r3.status === 'fulfilled' ? r3.value : []),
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
        catalogStore.updateSyncState(pid, { lastError: msg, status: 'error' });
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
    globalCache.clearByPrefix('releases:');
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
    const normalizedId =
      jobId === 'hourly_releases_calendar' || jobId === 'hourly_trends_calendar' || jobId === 'sync_releases'
        ? 'releases_hourly'
        : jobId === 'providers_12h_br'
          ? 'providers_12h'
          : jobId === 'daily_datasets_alerts' || jobId === 'daily_datasets_channels'
            ? 'datasets_daily'
            : jobId;

    const job = this.scheduledJobs.find((j) => j.id === normalizedId);
    if (job && job.status === 'running') return;
    if (job) job.status = 'running';

    try {
      if (normalizedId === 'cleanup_cache') {
        globalCache.clearAll();
      } else if (normalizedId === 'releases_hourly') {
        globalCache.clearByPrefix('releases:');
        const [cmM, cmS, kc, trk, eps] = await Promise.allSettled([
          this.cinemeta.getTopCatalog('movie', 24, 1),
          this.cinemeta.getTopCatalog('series', 24, 1),
          this.kinocheck.getLatestTrailers(20),
          this.trakt.getTrending(20),
          this.tvmaze.getRecentEpisodes(24),
          this.getReleasesFeed('BR'),
          this.getCalendar(),
        ]);
        const batch: MediaItem[] = [
          ...(cmM.status === 'fulfilled' ? cmM.value : []),
          ...(cmS.status === 'fulfilled' ? cmS.value : []),
          ...(kc.status === 'fulfilled' ? kc.value : []),
          ...(trk.status === 'fulfilled' ? trk.value : []),
        ];
        if (batch.length > 0) catalogStore.upsertBatch(batch);
        if (eps.status === 'fulfilled' && eps.value.length > 0) catalogStore.upsertEpisodes(eps.value);
        globalCache.clearByPrefix('home:');
      } else if (normalizedId === 'providers_12h') {
        globalCache.clearByPrefix('watchmode:releases');
        globalCache.clearByPrefix('streamavail:changes');
        globalCache.clearByPrefix('releases:');
        const [wmRel, saNew, saExp] = await Promise.allSettled([
          this.watchmode.getRecentStreamingReleases(18),
          this.streamingAvailability.getCatalogChangesBR('new', 16),
          this.streamingAvailability.getCatalogChangesBR('expiring', 16),
        ]);
        const batch = [
          ...(wmRel.status === 'fulfilled' ? wmRel.value : []),
          ...(saNew.status === 'fulfilled' ? saNew.value : []),
          ...(saExp.status === 'fulfilled' ? saExp.value : []),
        ];
        if (batch.length > 0) catalogStore.upsertBatch(batch);
      } else if (normalizedId === 'watch_alerts_daily') {
        await this.checkStreamingAlerts();
      } else if (normalizedId === 'datasets_daily') {
        const [locRes, eurRes, vimRes, ancRes, wdRes] = await Promise.allSettled([
          this.libraryOfCongress.getCatalog('films', 18, 1),
          this.europeana.getCatalog('films', 14, 1),
          this.vimeo.getCatalog('films', 14, 1),
          this.ancine.getCatalog('br', 24),
          this.wikidata.getCatalog('public_domain', 16),
          this.imdbDatasets.runDailyImport(400),
          this.animeOfflineDb.runDailyImport(12_000),
        ]);
        const batch: MediaItem[] = [
          ...(locRes.status === 'fulfilled' ? locRes.value : []),
          ...(eurRes.status === 'fulfilled' ? eurRes.value : []),
          ...(vimRes.status === 'fulfilled' ? vimRes.value : []),
          ...(ancRes.status === 'fulfilled' ? ancRes.value : []),
          ...(wdRes.status === 'fulfilled' ? wdRes.value : []),
        ];
        if (batch.length > 0) catalogStore.upsertBatch(batch);
        globalCache.clearByPrefix('home:');
        catalogStore.flushNow();
      } else if (normalizedId === 'sync_catalog' || normalizedId === 'sync_incremental') {
        await this.syncIncremental(undefined, 1);
      } else {
        await this.getHomeFeed(false);
      }
      if (job) {
        job.lastRunAt = new Date().toISOString();
        job.status = 'ok';
      }
    } catch {
      if (job) job.status = 'error';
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
    globalCache.clearByPrefix('releases:');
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
      peertube: 'pt:',
      library_of_congress: 'loc:',
      europeana: 'europeana:',
      vimeo: 'vimeo:',
      tvmaze: 'tvmaze:',
      anilist: 'anilist:',
      simkl: 'simkl:',
      tmdb: 'tmdb:',
      omdb: 'omdb:',
      mdblist: 'mdblist:',
      wikipedia_pt: 'wiki_pt:',
      youtube: 'yt:',
      youtube_data: 'yt:',
    };
    globalCache.clearByPrefix('home:');
    globalCache.clearByPrefix('releases:');
    return globalCache.clearByPrefix(prefixMap[providerId] || providerId);
  }

  private buildSectionPools(adFreeOnly: boolean, region = 'BR', releaseWindowDays = 90) {
    const all = catalogStore.getAllItems();
    const recentEps = catalogStore.getRecentEpisodes();

    const filterAds = (list: MediaItem[]) =>
      adFreeOnly ? list.filter((i) => !i.hasAds && !i.hasUnknownAds) : list;

    const pool = filterAds(all);
    const episodesPool = filterAds(recentEps);

    const watchNow = pool
      .filter(
        (i) =>
          i.isPlayable &&
          i.isFree &&
          !i.hasAds &&
          !i.hasUnknownAds &&
          !i.isUpcoming &&
          i.contentKind !== 'trailer',
      )
      .sort((a, b) => {
        const aBlender =
          a.id.startsWith('ia:BigBuckBunny') ||
          a.id.startsWith('ia:Sintel') ||
          a.id.startsWith('ia:ElephantsDream') ||
          a.id.startsWith('ia:Tears-of-Steel')
            ? 30
            : 0;
        const bBlender =
          b.id.startsWith('ia:BigBuckBunny') ||
          b.id.startsWith('ia:Sintel') ||
          b.id.startsWith('ia:ElephantsDream') ||
          b.id.startsWith('ia:Tears-of-Steel')
            ? 30
            : 0;
        const aSeries = a.isCompleteSeries ? 20 : 0;
        const bSeries = b.isCompleteSeries ? 20 : 0;
        return bBlender + bSeries + (b.rating || 7) - (aBlender + aSeries + (a.rating || 7));
      });

    const recentReleases = pool
      .filter((i) => !i.isUpcoming && isWithinReleaseWindow(i.releaseDate, releaseWindowDays))
      .sort((a, b) => {
        const aRegionBoost = a.territory === region ? 1 : 0;
        const bRegionBoost = b.territory === region ? 1 : 0;
        if (bRegionBoost !== aRegionBoost) return bRegionBoost - aRegionBoost;
        return (b.releaseDate || '').localeCompare(a.releaseDate || '');
      });

    const newlyAdded = [...pool]
      .filter((i) => !i.isUpcoming)
      .sort((a, b) => {
        const cmp = (b.addedAt || '').localeCompare(a.addedAt || '');
        if (cmp !== 0) return cmp;
        return (b.isPlayable ? 1 : 0) - (a.isPlayable ? 1 : 0);
      });

    const newEpisodes = [...episodesPool].sort((a, b) => {
      if (a.isPlayable !== b.isPlayable) return a.isPlayable ? -1 : 1;
      return (b.releaseDate || b.addedAt || '').localeCompare(a.releaseDate || a.addedAt || '');
    });

    const completeSeries = pool
      .filter((i) => i.mediaType === 'series' && i.isCompleteSeries === true && i.isPlayable)
      .sort((a, b) => (b.availableEpisodes || 0) - (a.availableEpisodes || 0));

    const portugueseBr = pool
      .filter(
        (i) =>
          !i.isUpcoming &&
          (i.providerId === 'ancine' ||
            i.country === 'BR' ||
            i.country === 'Brasil' ||
            i.hasPortugueseAudio ||
            i.hasPortugueseSubtitles ||
            i.territory === 'BR' ||
            i.languages.some((l) => l.toLowerCase().startsWith('pt') || l.toLowerCase().includes('por'))),
      )
      .sort((a, b) => (b.isPlayable ? 10 : 0) - (a.isPlayable ? 10 : 0));

    const independent = pool
      .filter((i) => (i.providerId === 'peertube' || i.providerId === 'vimeo') && i.isPlayable)
      .sort((a, b) => (b.releaseDate || '').localeCompare(a.releaseDate || ''));

    const animes = pool
      .filter((i) => i.mediaType === 'anime' && !i.isUpcoming)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    const classicAnimation = pool
      .filter(
        (i) =>
          (i.providerId === 'internet_archive' || i.providerId === 'library_of_congress') &&
          i.isPlayable &&
          (i.mediaType === 'short' ||
            i.genres.some((g) => /anima[cç][aã]o|animation|cartoon/i.test(g))),
      )
      .sort((a, b) => (b.rating || 7) - (a.rating || 7));

    const classics = pool
      .filter(
        (i) =>
          (i.providerId === 'internet_archive' || i.providerId === 'library_of_congress' || i.providerId === 'europeana') &&
          i.isPlayable &&
          i.mediaType === 'movie' &&
          !i.genres.some((g) => /anima[cç][aã]o|animation|cartoon/i.test(g)) &&
          (!i.year || i.year <= 2005),
      )
      .sort((a, b) => (b.year || 0) - (a.year || 0));

    const upcoming = pool
      .filter((i) => i.isUpcoming === true)
      .sort((a, b) => (a.releaseDate || '9999').localeCompare(b.releaseDate || '9999'));

    const tmdbOrTraktTrending = pool
      .filter((i) => (i.providerId === 'tmdb' || i.providerId === 'trakt') && !i.isUpcoming)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    const trendingBr =
      tmdbOrTraktTrending.length > 0
        ? tmdbOrTraktTrending
        : [
            ...recentReleases,
            ...pool
              .filter(
                (i) =>
                  (i.providerId === 'cinemeta' || i.providerId === 'simkl' || i.providerId === 'tvmaze') &&
                  !i.isUpcoming &&
                  i.mediaType !== 'trailer',
              )
              .sort((a, b) => (b.rating || 0) - (a.rating || 0)),
          ].filter((item, idx, arr) => arr.findIndex((x) => x.id === item.id) === idx);

    const simklTrending = pool.filter((i) => i.providerId === 'simkl' && !i.isUpcoming);

    const popularMovies = pool
      .filter((i) => (i.providerId === 'cinemeta' || i.providerId === 'trakt' || i.providerId === 'tmdb') && i.mediaType === 'movie' && !i.isUpcoming)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    const popularSeries = pool
      .filter((i) => (i.providerId === 'cinemeta' || i.providerId === 'trakt' || i.providerId === 'tvmaze') && i.mediaType === 'series' && !i.isUpcoming && !i.isCompleteSeries)
      .sort((a, b) => (b.rating || 0) - (a.rating || 0));

    const recentTrailers = pool
      .filter((i) => i.providerId === 'kinocheck' || i.mediaType === 'trailer')
      .sort((a, b) => (b.addedAt || '').localeCompare(a.addedAt || ''));

    return {
      watch_now: watchNow,
      new_episodes: newEpisodes,
      trending_br: trendingBr,
      simkl_trending: simklTrending,
      popular_movies: popularMovies,
      popular_series: popularSeries,
      trending_animes: animes,
      complete_series: completeSeries,
      classics,
      classic_animation: classicAnimation,
      independent,
      independent_peertube: independent,
      portuguese_br: portugueseBr,
      recent_trailers: recentTrailers,
      newly_added: newlyAdded,
      upcoming,
      recent_releases: recentReleases,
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

    // Hero Banner 100% reproduzível dentro do player do aplicativo
    const heroCandidates = deduplicateMedia([
      ...pools.watch_now.slice(0, 3),
      ...pools.complete_series.slice(0, 1),
      ...pools.independent.slice(0, 1),
      ...pools.classics.slice(0, 2),
      ...pools.classic_animation.slice(0, 1),
    ]).filter((item) => item.isPlayable && !item.isUpcoming);
    const hero = (heroCandidates.length > 0 ? heroCandidates : pools.watch_now).slice(0, 6);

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

    // Exatamente as 15 seções de ficção na ordem definida
    pushSection(
      'watch_now',
      'Assistir agora — Grátis e sem anúncios',
      'Filmes, séries clássicas e animações completos em domínio público e Creative Commons prontos para reproduzir',
      'poster',
      14,
    );
    pushSection(
      'new_episodes',
      'Novos episódios',
      'Episódios recentes da grade e episódios completos prontos para reprodução',
      'backdrop',
      14,
    );
    pushSection(
      'trending_br',
      'Em alta no Brasil',
      'Tendências diárias de filmes e séries de ficção via TMDB e Trakt',
      'top10',
      12,
    );
    pushSection(
      'simkl_trending',
      'Em alta no Simkl',
      'Tendências diárias de cinema, séries e animes — dados por Simkl',
      'top10',
      12,
    );
    pushSection(
      'popular_movies',
      'Populares — Filmes',
      'Longas de ficção mais populares via Cinemeta (Stremio), Trakt e TMDB',
      'top10',
      12,
    );
    pushSection(
      'popular_series',
      'Populares — Séries',
      'Séries de ficção em destaque com guia de temporadas via Cinemeta, TVMaze e Trakt',
      'top10',
      12,
    );
    pushSection(
      'trending_animes',
      'Animes da temporada',
      'Catálogo em cascata AniList → Jikan → Kitsu → Shikimori',
      'poster',
      14,
    );
    pushSection(
      'complete_series',
      'Séries completas para assistir',
      'Temporadas integrais em domínio público prontas para maratonar no player',
      'poster',
      12,
    );
    pushSection(
      'classics',
      'Clássicos do cinema',
      'Filmes de ficção clássicos, noir e sci-fi retrô via Internet Archive, Library of Congress e Europeana',
      'poster',
      14,
    );
    pushSection(
      'classic_animation',
      'Animações clássicas',
      'Animações restauradas e curtas em domínio público e licenças abertas (Internet Archive e Library of Congress)',
      'poster',
      14,
    );
    pushSection(
      'independent',
      'Cinema independente',
      'Filmes e curtas autorais de ficção em Creative Commons via PeerTube e Vimeo CC',
      'backdrop',
      14,
    );
    pushSection(
      'portuguese_br',
      'Cinema brasileiro',
      'Obras de ficção brasileiras via Ancine (dados.gov.br), TMDB (origem BR) e acervo em português',
      'poster',
      14,
    );
    pushSection(
      'recent_trailers',
      'Trailers recentes',
      'Trailers oficiais recentes via KinoCheck reproduzidos pelo player oficial do YouTube',
      'backdrop',
      14,
    );
    pushSection(
      'newly_added',
      'Chegaram ao Lumina',
      'Últimas obras de ficção indexadas e verificadas no catálogo',
      'backdrop',
      14,
    );
    pushSection(
      'upcoming',
      'Em breve',
      'Próximas estreias de ficção (ative "Me avise quando chegar ao streaming" para monitorar no BR)',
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
    category: 'movies' | 'series' | 'animes' | 'playable',
    subfilter?: string,
  ): Promise<MediaItem[]> {
    await this.ensureHydrated();
    const all = catalogStore.getAllItems();
    if (category === 'playable') {
      return all.filter((i) => i.isPlayable && !i.isUpcoming && i.contentKind !== 'trailer');
    }
    if (category === 'movies') {
      return all
        .filter((i) => i.mediaType === 'movie' || i.mediaType === 'short')
        .sort((a, b) => Number(b.isPlayable && !b.isUpcoming) - Number(a.isPlayable && !a.isUpcoming) || (b.rating || 0) - (a.rating || 0));
    }
    if (category === 'series') {
      return all
        .filter((i) => i.mediaType === 'series')
        .sort((a, b) => Number(b.isPlayable && !b.isUpcoming) - Number(a.isPlayable && !a.isUpcoming) || (b.rating || 0) - (a.rating || 0));
    }
    if (category === 'animes') {
      const list = all.filter((i) => i.mediaType === 'anime');
      if (subfilter === 'upcoming') return list.filter((i) => i.isUpcoming);
      if (subfilter === 'airing' || subfilter === 'season') return list.filter((i) => !i.isUpcoming);
      return list;
    }
    return all;
  }

  async getSearchSuggestions(
    query: string,
    mode: 'watch_now' | 'full_catalog' = 'full_catalog',
  ): Promise<{ id: string; title: string; year?: number; mediaType: string; isPlayable: boolean; providerName: string }[]> {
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
      addTask('europeana', () => this.europeana.search(query, 10, 1));
      addTask('vimeo', () => this.vimeo.search(query, 10, 1));
      if (!effectivePlayableOnly) {
        addTask('tvmaze', () => this.tvmaze.search(query, 12));
        addTask('anilist', () => this.anilist.search(query, 12));
        addTask('tmdb', () => this.tmdb.search(query, 12, 1));
      }

      const settled = await Promise.all(tasks);
      const liveHits = settled.flat();
      if (liveHits.length > 0) {
        catalogStore.upsertBatch(liveHits);
        rawItems = deduplicateMedia([...liveHits, ...rawItems]);
      }
    } else {
      providersQueried.push('internet_archive', 'peertube', 'library_of_congress', 'tvmaze', 'anilist', 'simkl');
    }

    const normGenre = filters.genre ? normalizeStr(filters.genre) : '';
    const normLang = filters.language ? normalizeStr(filters.language) : '';

    const scored = rawItems
      .filter((item) => {
        if (filters.mediaType && filters.mediaType !== 'all' && item.mediaType !== filters.mediaType) return false;
        if (filters.freeOnly && !item.isFree) return false;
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
   * Página do título: agrega trailer oficial (KinoCheck → YouTube → TMDB), notas (MDBList/OMDb),
   * datas BR (TMDB), "Assistir em..." (TMDB JustWatch + Watchmode + Streaming Availability, SOMENTE aqui!),
   * sinopse em português (Wikipedia REST pt), cruzamento de IDs de anime e streams legais de domínio público/CC.
   */
  async getMediaDetails(
    canonicalId: string,
    weights: SourceRankingWeights = DEFAULT_SOURCE_WEIGHTS,
    preferredLang = 'pt-BR',
  ): Promise<MediaDetails | null> {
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
    } else if (prefix === 'pt') {
      details = await this.peertube.getDetails(nativeId);
    } else if (prefix === 'loc') {
      details = await this.libraryOfCongress.getDetails(nativeId);
    } else if (prefix === 'eur' || prefix === 'europeana') {
      details = await this.europeana.getDetails(nativeId);
    } else if (prefix === 'vimeo') {
      details = await this.vimeo.getDetails(nativeId);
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
      const cached = catalogStore.getById(targetId);
      if (cached) {
        if (cached.externalIds.tmdbId && this.tmdb.getManifest().keyConfigured) {
          const tm = await this.tmdb
            .getDetails(`${cached.mediaType === 'series' ? 'tv' : 'movie'}:${cached.externalIds.tmdbId}`)
            .catch(() => null);
          if (tm) {
            details = {
              ...tm,
              ...cached,
              cast: tm.cast,
              seasons: tm.seasons,
              trailers: tm.trailers,
              sources: tm.sources,
              releaseDates: tm.releaseDates || cached.releaseDates,
              watchProviders: mergeWatchProviders(cached.watchProviders, tm.watchProviders),
              similar: [],
            };
          }
        }
        if (!details && cached.externalIds.imdbId) {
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

    // 1) Local zero-latency enrichments: IMDb Datasets + Anime Offline DB ID cross-reference
    if (details.externalIds.imdbId) {
      const ds = this.imdbDatasets.getByImdbId(details.externalIds.imdbId);
      if (ds) {
        if (!details.rating) {
          details.rating = ds.averageRating;
          details.ratingSource = 'IMDb Datasets';
        }
        details.ratings = { ...(details.ratings || {}), imdb: details.ratings?.imdb ?? ds.averageRating };
        if (!details.totalEpisodes && ds.episodeCount) details.totalEpisodes = ds.episodeCount;
        details.provenance = Array.from(new Set([...details.provenance, 'IMDb Datasets']));
      }
    }

    if (details.mediaType === 'anime') {
      const xref = this.animeOfflineDb.crossReference(details.externalIds, details.title);
      if (xref.anilistId || xref.malId || xref.kitsuId) {
        details.externalIds = { ...details.externalIds, ...xref };
        details.provenance = Array.from(new Set([...details.provenance, 'Anime Offline DB']));
      }
    }

    // 2) Parallel on-demand detail enrichments (NEVER executed on catalog grids!)
    const isSeriesLike = details.mediaType === 'series' || details.mediaType === 'anime';
    const needsPtSynopsis = !looksLikePortuguese(details.synopsis);

    const enrichTasks = await Promise.allSettled([
      // 0: OMDb
      details.externalIds.imdbId ? this.omdb.enrichByImdbId(details.externalIds.imdbId) : Promise.resolve(null),
      // 1: MDBList (IMDb, Rotten Tomatoes, Metacritic, Letterboxd)
      details.externalIds.imdbId || details.externalIds.tmdbId
        ? this.mdblist.getRatings({
            imdbId: details.externalIds.imdbId,
            tmdbId: details.externalIds.tmdbId,
            mediaType: isSeriesLike ? 'series' : 'movie',
          })
        : Promise.resolve(null),
      // 2: Wikidata
      this.wikidata.enrichByExternalIds({
        imdbId: details.externalIds.imdbId,
        tmdbId: details.externalIds.tmdbId,
        tvmazeId: details.externalIds.tvmazeId,
      }),
      // 3: Wikipedia REST pt (sinopse em português)
      needsPtSynopsis ? this.wikipediaPt.getSummaryPt(details.title, details.mediaType) : Promise.resolve(null),
      // 4: TMDB BR Watch Providers (JustWatch) if tmdbId present and not yet loaded
      details.externalIds.tmdbId && (!details.watchProviders || details.watchProviders.length === 0)
        ? this.tmdb.getWatchProvidersBR(isSeriesLike ? 'tv' : 'movie', details.externalIds.tmdbId)
        : Promise.resolve([]),
      // 5: TMDB BR Release Dates if movie with tmdbId and releaseDates not yet loaded
      details.externalIds.tmdbId && details.mediaType === 'movie' && !details.releaseDates
        ? this.tmdb.getReleaseDatesBR(details.externalIds.tmdbId)
        : Promise.resolve(null),
      // 6: Watchmode BR availability (on-demand ONLY)
      details.mediaType === 'movie' || details.mediaType === 'series' || details.mediaType === 'anime'
        ? this.watchmode.getAvailabilityForTitle({
            imdbId: details.externalIds.imdbId,
            tmdbId: details.externalIds.tmdbId,
            title: details.title,
            region: 'BR',
          })
        : Promise.resolve([]),
      // 7: Streaming Availability BR (on-demand ONLY)
      details.mediaType === 'movie' || details.mediaType === 'series' || details.mediaType === 'anime'
        ? this.streamingAvailability.getAvailabilityForTitle({
            imdbId: details.externalIds.imdbId,
            tmdbId: details.externalIds.tmdbId,
            mediaType: isSeriesLike ? 'series' : 'movie',
            country: 'br',
          })
        : Promise.resolve([]),
      // 8: KinoCheck trailer by TMDB ID
      details.externalIds.tmdbId && (details.mediaType === 'movie' || details.mediaType === 'series')
        ? this.kinocheck.getTrailerByTmdbId(details.externalIds.tmdbId, details.mediaType === 'series' ? 'series' : 'movie')
        : Promise.resolve([]),
      // 9: Fanart.tv HD artwork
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
      if (omdbInfo.imdbRating) {
        if (!details.rating) {
          details.rating = omdbInfo.imdbRating;
          details.ratingSource = 'IMDb (OMDb)';
        }
        details.ratings = { ...(details.ratings || {}), imdb: details.ratings?.imdb ?? omdbInfo.imdbRating };
      }
      details.provenance = Array.from(new Set([...details.provenance, 'OMDb']));
    }

    const mdbInfo = enrichTasks[1].status === 'fulfilled' ? enrichTasks[1].value : null;
    if (mdbInfo) {
      details.ratings = { ...(details.ratings || {}), ...mdbInfo.ratings };
      if (!details.rating && mdbInfo.ratings.imdb) {
        details.rating = mdbInfo.ratings.imdb;
        details.ratingSource = 'IMDb (MDBList)';
      }
      if (mdbInfo.traktId && !details.externalIds.traktId) details.externalIds.traktId = mdbInfo.traktId;
      details.provenance = Array.from(new Set([...details.provenance, 'MDBList']));
    }

    const wdInfo = enrichTasks[2].status === 'fulfilled' ? enrichTasks[2].value : null;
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

    const wikiPt = enrichTasks[3].status === 'fulfilled' ? enrichTasks[3].value : null;
    if (wikiPt && wikiPt.extract) {
      details.synopsis = wikiPt.extract;
      details.provenance = Array.from(new Set([...details.provenance, 'Wikipédia PT']));
    }

    const tmdbProviders = enrichTasks[4].status === 'fulfilled' ? enrichTasks[4].value : [];
    const tmdbDates = enrichTasks[5].status === 'fulfilled' ? enrichTasks[5].value : null;
    const wmOffers = enrichTasks[6].status === 'fulfilled' ? enrichTasks[6].value : [];
    const saOffers = enrichTasks[7].status === 'fulfilled' ? enrichTasks[7].value : [];

    if (tmdbDates) {
      details.releaseDates = { ...(details.releaseDates || {}), ...tmdbDates };
    }

    const incomingWatchOffers: WatchProviderOffer[] = [
      ...tmdbProviders,
      ...wmOffers.map((o) => ({
        name: o.name,
        type: o.type,
        deeplink: o.url,
        region: 'BR',
        source: o.provider,
      })),
      ...saOffers.map((o) => ({
        name: o.name,
        logo: o.logo,
        type: o.type,
        deeplink: o.url,
        region: 'BR',
        source: o.provider,
      })),
    ];

    if (incomingWatchOffers.length > 0) {
      details.watchProviders = mergeWatchProviders(details.watchProviders, incomingWatchOffers);
      details.externalWatchProviders = details.watchProviders.map((wp) => ({
        name: wp.name,
        type: wp.type === 'ads' ? 'free' : wp.type,
        url: wp.deeplink,
      }));
      if (tmdbProviders.length > 0) details.provenance = Array.from(new Set([...details.provenance, 'TMDB (JustWatch)']));
      if (wmOffers.length > 0) details.provenance = Array.from(new Set([...details.provenance, 'Watchmode']));
      if (saOffers.length > 0) details.provenance = Array.from(new Set([...details.provenance, 'Streaming Availability']));
    }

    // 3) Official Trailer Cascade: KinoCheck → TMDB videos (already in details.trailers) → YouTube Data API v3
    const kcTrailers = enrichTasks[8].status === 'fulfilled' ? enrichTasks[8].value : [];
    if (kcTrailers.length > 0) {
      const existingUrls = new Set(details.trailers.map((t) => t.embedUrl));
      const mergedTrailers = [...kcTrailers.filter((t) => !existingUrls.has(t.embedUrl)), ...details.trailers];
      details.trailers = mergedTrailers;
      details.provenance = Array.from(new Set([...details.provenance, 'KinoCheck']));
    }

    if (details.trailers.length === 0) {
      const ytTrailers = await this.youtube
        .searchOfficialTrailer(details.originalTitle || details.title, details.year)
        .catch(() => []);
      if (ytTrailers.length > 0) {
        details.trailers = ytTrailers;
        details.provenance = Array.from(new Set([...details.provenance, 'YouTube Official']));
      }
    }
    details.hasTrailer = details.trailers.length > 0;

    const fanartArt = enrichTasks[9].status === 'fulfilled' ? enrichTasks[9].value : null;
    if (fanartArt) {
      if (fanartArt.logoUrl) details.logoUrl = fanartArt.logoUrl;
      if (fanartArt.bannerUrl) details.bannerUrl = fanartArt.bannerUrl;
      if (!details.backdropUrl && fanartArt.backdropUrl) details.backdropUrl = fanartArt.backdropUrl;
      details.provenance = Array.from(new Set([...details.provenance, 'Fanart.tv']));
    }

    // 4) Cross-provider legal public domain / CC match (local catalog + Internet Archive)
    let allSources = [...details.sources];
    if (allSources.length === 0 && details.mediaType !== 'trailer') {
      const targetNorm = normalizeStr(details.originalTitle || details.title);
      if (targetNorm.length >= 4) {
        const localPlayableMatch = catalogStore.getAllItems().find(
          (c) =>
            c.id !== details!.id &&
            c.isPlayable &&
            !c.isUpcoming &&
            c.contentKind !== 'trailer' &&
            (normalizeStr(c.title) === targetNorm || normalizeStr(c.originalTitle || '') === targetNorm) &&
            (!details!.year || !c.year || Math.abs(c.year - details!.year) <= 2),
        );
        if (localPlayableMatch?.externalIds.archiveId) {
          const extra = await this.internetArchive.getStreams(localPlayableMatch.externalIds.archiveId).catch(() => []);
          allSources = [...allSources, ...extra];
          if (extra.length > 0) {
            details.provenance = Array.from(new Set([...details.provenance, 'Internet Archive']));
          }
        }
      }
    }

    if (allSources.length === 0 && (details.mediaType === 'movie' || details.mediaType === 'short') && prefix !== 'ia' && details.year) {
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

    // OpenSubtitles pt-BR fallback for public-domain / open-license full videos
    if (
      allSources.length > 0 &&
      (prefix === 'ia' || prefix === 'loc' || prefix === 'eur' || prefix === 'europeana') &&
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
    } else if (details.watchProviders && details.watchProviders.length > 0) {
      details.availability = 'external_platform';
    } else if (details.availability === 'free_ad_free') {
      details.availability = 'no_source';
    }

    catalogStore.upsertBatch([details]);

    try {
      const pool = await this.getCategoryCatalog(
        details.mediaType === 'anime'
          ? 'animes'
          : details.mediaType === 'series'
            ? 'series'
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
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.releases, async () => {
      const [tvCal, animeCal, traktCal, simklCal] = await Promise.allSettled([
        this.tvmaze.getCalendar(),
        this.anilist.getCalendar(),
        this.trakt.getCalendar(7),
        this.simkl.getCalendar(),
      ]);

      return [
        ...(tvCal.status === 'fulfilled' ? tvCal.value : []),
        ...(animeCal.status === 'fulfilled' ? animeCal.value : []),
        ...(traktCal.status === 'fulfilled' ? traktCal.value : []),
        ...(simklCal.status === 'fulfilled' ? simklCal.value : []),
      ].sort((a, b) => `${a.date} ${a.time || ''}`.localeCompare(`${b.date} ${b.time || ''}`));
    });
  }

  getSourcesHealth(): SourcesHealthResponse {
    const KEY_ENV_MAP: Record<string, string> = {
      tmdb: 'TMDB_API_KEY',
      omdb: 'OMDB_API_KEY',
      mdblist: 'MDBLIST_API_KEY',
      trakt: 'TRAKT_CLIENT_ID',
      simkl: 'SIMKL_CLIENT_ID',
      kinocheck: 'KINOCHECK_API_KEY',
      youtube: 'YOUTUBE_API_KEY',
      europeana: 'EUROPEANA_API_KEY',
      vimeo: 'VIMEO_TOKEN',
      watchmode: 'WATCHMODE_API_KEY',
      streaming_availability: 'STREAMING_AVAILABILITY_KEY',
      opensubtitles: 'OPENSUBTITLES_API_KEY',
      fanart: 'FANART_API_KEY',
    };
    const VIDEO_IDS = new Set([
      'internet_archive',
      'peertube',
      'library_of_congress',
      'europeana',
      'vimeo',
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
      relax: ['comedia', 'animacao', 'familia', 'aventura'],
      thrill: ['suspense', 'terror', 'crime', 'acao'],
      think: ['ficcao cientifica', 'misterio', 'suspense', 'drama'],
      laugh: ['comedia', 'animacao', 'infantil'],
      epic: ['acao', 'fantasia', 'ficcao cientifica', 'aventura', 'guerra'],
      classic: ['faroeste', 'drama', 'suspense', 'romance'],
      space: ['ficcao cientifica', 'aventura', 'acao'],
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
