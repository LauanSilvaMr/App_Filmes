export type MediaType = 'movie' | 'series' | 'anime' | 'short' | 'trailer';

export type ProviderCategory =
  | 'metadata'
  | 'catalog'
  | 'streaming'
  | 'subtitle'
  | 'trailer'
  | 'personal_library'
  | 'image'
  | 'availability'
  | 'recommendation';

export type ProviderCapability =
  | 'search'
  | 'discover'
  | 'trending'
  | 'catalog'
  | 'details'
  | 'seasons'
  | 'episodes'
  | 'streams'
  | 'subtitles'
  | 'trailers'
  | 'images'
  | 'availability'
  | 'validateStream'
  | 'refreshStream'
  | 'calendar';

export type AvailabilityStatus =
  | 'free_ad_free'
  | 'free_with_ads'
  | 'personal_library'
  | 'external_platform'
  | 'requires_auth'
  | 'region_unavailable'
  | 'temporarily_unavailable'
  | 'pending_validation'
  | 'no_source';

export interface LicenseInfo {
  name: string;
  url?: string;
  attribution?: string;
  author?: string;
  sourceUrl?: string;
  allowsDirectPlay: boolean;
  allowsDownload: boolean;
  hasAds: boolean;
  verified: boolean;
}

export interface ExternalIds {
  tmdbId?: string;
  imdbId?: string;
  tvmazeId?: string;
  traktId?: string;
  simklId?: string;
  anilistId?: string;
  malId?: string;
  kitsuId?: string;
  shikimoriId?: string;
  locId?: string;
  europeanaId?: string;
  vimeoId?: string;
  wikidataId?: string;
  ancineId?: string;
  archiveId?: string;
  peertubeUuid?: string;
  peertubeHost?: string;
  jellyfinId?: string;
}

export interface AggregatedRatings {
  imdb?: number;
  rt?: number; // Rotten Tomatoes Tomatometer 0..100
  metacritic?: number; // 0..100
  letterboxd?: number; // 0..5
}

export interface ReleaseDatesBR {
  theatricalBR?: string; // YYYY-MM-DD
  digitalBR?: string; // YYYY-MM-DD
  streamingBR?: string; // YYYY-MM-DD
  tvBR?: string; // YYYY-MM-DD
}

export interface WatchProviderOffer {
  name: string;
  logo?: string;
  type: 'flatrate' | 'free' | 'ads' | 'rent' | 'buy';
  deeplink?: string;
  region?: string;
  source?: string; // e.g. 'TMDB (JustWatch)', 'Watchmode', 'Streaming Availability'
}

export interface SubtitleTrack {
  id: string;
  label: string;
  language: string;
  format: 'vtt' | 'srt';
  url: string;
  providerId: string;
}

export interface AudioTrackInfo {
  id: string;
  label: string;
  language: string;
  codec?: string;
  isDubbed?: boolean;
}

export interface StreamVariant {
  url: string;
  resolution: number; // e.g., 360, 480, 720, 1080, 2160
  label: string; // e.g., "1080p", "720p", "HLS Auto"
  format: 'mp4' | 'webm' | 'ogv' | 'hls' | 'dash' | 'embed';
  codec?: string;
  sizeBytes?: number;
  bitrateKbps?: number;
  referrer?: string;
  userAgent?: string;
}

export interface SourceScoreBreakdown {
  total: number; // 0..100
  stability: number;
  quality: number;
  language: number;
  speed: number;
  subtitles: number;
  compatibility: number;
}

export interface SourceRankingWeights {
  stability: number; // default 25
  quality: number; // default 20
  language: number; // default 20
  speed: number; // default 15
  subtitles: number; // default 10
  compatibility: number; // default 10
}

export interface ResolvedSource {
  id: string;
  providerId: string;
  providerName: string;
  editionName: string;
  playbackType: 'direct' | 'hls' | 'embed' | 'personal';
  variants: StreamVariant[];
  bestResolution: number;
  format: 'mp4' | 'webm' | 'ogv' | 'hls' | 'dash' | 'embed';
  codec: string;
  language: string;
  dubbed: boolean;
  subtitled: boolean;
  subtitles: SubtitleTrack[];
  audioTracks: AudioTrackInfo[];
  sizeBytes?: number;
  estimatedSpeedMs: number;
  stabilityScore: number; // 0..100
  allowsDownload: boolean;
  hasAds: boolean;
  origin: 'public_domain' | 'open_license' | 'independent' | 'personal_library' | 'official_channel';
  license: LicenseInfo;
  indicators: ('recommended' | 'best_quality' | 'most_stable' | 'low_bandwidth' | 'direct_play' | 'personal_library')[];
  score: SourceScoreBreakdown;
  validatedAt: string;
}

export interface MediaItem {
  id: string; // canonical key e.g. "ia:night_of_the_living_dead"
  providerId: string;
  providerName: string;
  mediaType: MediaType;
  contentKind?: 'feature' | 'episode' | 'short' | 'trailer' | 'extra';
  title: string;
  originalTitle?: string;
  romanizedTitle?: string;
  alternativeTitles?: string[];
  synopsis: string;
  year?: number;
  releaseDate?: string;
  releaseDateUncertain?: boolean;
  releaseType?: 'theatrical' | 'digital' | 'broadcast' | 'archive' | 'upcoming';
  territory?: string;
  addedAt?: string;
  lastVerifiedAt?: string;
  expiresAt?: string;
  isUpcoming?: boolean;
  isCompleteSeries?: boolean;
  expectedEpisodes?: number;
  availableEpisodes?: number;
  episodeBadge?: string; // e.g. "T01E02"
  parentSeriesId?: string;
  parentSeriesTitle?: string;
  franchiseName?: string;
  durationMinutes?: number;
  rating?: number; // 0..10 real API rating only, undefined if unavailable
  ratingSource?: string;
  ageRating?: string;
  genres: string[];
  languages: string[];
  hasPortugueseAudio?: boolean;
  hasPortugueseSubtitles?: boolean;
  country?: string;
  posterUrl?: string;
  backdropUrl?: string;
  thumbnailUrl?: string;
  logoUrl?: string;
  bannerUrl?: string;
  qualityLabel?: string;
  hasAds: boolean;
  hasUnknownAds?: boolean;
  isFree: boolean;
  isPlayable: boolean;
  hasTrailer?: boolean;
  availability: AvailabilityStatus;
  externalIds: ExternalIds;
  license?: LicenseInfo;
  sourceUrl?: string;
  provenance: string[];
  introSkipWindow?: { startSec: number; endSec: number; verified: boolean };
  publicDomainVerified?: boolean;
  ratings?: AggregatedRatings;
  releaseDates?: ReleaseDatesBR;
  watchProviders?: WatchProviderOffer[];
  leavingDate?: string; // YYYY-MM-DD when title is leaving a BR catalog
  leavingService?: string;
  countdownDays?: number;
}

export interface NormalizedTitleStream {
  url: string;
  format: 'mp4' | 'hls' | 'dash' | 'webm' | 'embed';
  quality: string;
  subtitles: { language: string; label: string; url: string; format: 'vtt' | 'srt' }[];
  referrer?: string;
  userAgent?: string;
}

export interface NormalizedTitle {
  id: string;
  source: string;
  type: 'movie' | 'series' | 'anime' | 'trailer';
  title: string;
  originalTitle: string;
  year?: number;
  overview: string;
  poster?: string;
  backdrop?: string;
  logo?: string;
  rating?: number;
  ratings?: AggregatedRatings;
  genres: string[];
  externalIds: {
    imdb?: string;
    tmdb?: string;
    tvmaze?: string;
    trakt?: string;
    simkl?: string;
    anilist?: string;
    mal?: string;
    kitsu?: string;
    shikimori?: string;
    loc?: string;
    europeana?: string;
    vimeo?: string;
    wikidata?: string;
    ancine?: string;
  };
  releaseDates?: ReleaseDatesBR;
  watchProviders?: WatchProviderOffer[];
  streams: NormalizedTitleStream[];
  trailer?: {
    site: 'YouTube' | 'Vimeo';
    videoId?: string;
    embedUrl: string;
    watchUrl: string;
    title?: string;
  };
  country?: string;
  languages?: string[];
  leavingDate?: string;
  leavingService?: string;
  updatedAt: string;
}

export interface ReleasesSection {
  id:
    | 'in_theaters_br'
    | 'streaming_this_week'
    | 'coming_soon'
    | 'new_episodes'
    | 'series_premieres'
    | 'most_anticipated'
    | 'simkl_trending'
    | 'season_animes'
    | 'leaving_soon';
  title: string;
  subtitle: string;
  items: MediaItem[];
  sourceAttribution: string;
  emptyHint?: string;
}

export interface ReleasesFeedResponse {
  generatedAt: string;
  region: string;
  sections: ReleasesSection[];
}

export interface StreamingAlert {
  id: string;
  mediaId: string;
  title: string;
  mediaType: MediaType;
  posterUrl?: string;
  year?: number;
  externalIds: ExternalIds;
  region: string;
  createdAt: string;
  lastCheckedAt?: string;
  status: 'watching' | 'available';
  matchedProviders?: WatchProviderOffer[];
  notifiedAt?: string;
}

export interface SourceHealthEntry {
  id: string;
  name: string;
  category: 'video' | 'catalog' | 'optional_keyed';
  status: 'active' | 'standby' | 'error' | 'degraded' | 'disabled';
  requiresKey: boolean;
  keyEnvVar?: string;
  keyConfigured: boolean;
  cacheTtlSeconds: number;
  catalogCount: number;
  playableCount: number;
  avgResponseMs: number;
  lastSyncAt: string | null;
  lastError: string | null;
  attributionRequired: string;
}

export interface SourcesHealthResponse {
  status: 'ok' | 'degraded';
  checkedAt: string;
  summary: {
    total: number;
    active: number;
    standby: number;
    error: number;
  };
  sources: SourceHealthEntry[];
}

export interface CastMember {
  id: string;
  name: string;
  character?: string;
  role?: string;
  imageUrl?: string;
}

export interface EpisodeItem {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  synopsis: string;
  airDate?: string;
  durationMinutes?: number;
  rating?: number;
  thumbnailUrl?: string;
  isPlayable: boolean;
  isSpecial?: boolean;
  availability: AvailabilityStatus;
  sources?: ResolvedSource[];
  introSkipWindow?: { startSec: number; endSec: number; verified: boolean };
}

export interface SeasonItem {
  id: string;
  seasonNumber: number;
  name: string;
  episodeCount: number;
  premiereDate?: string;
  posterUrl?: string;
  episodes: EpisodeItem[];
}

export interface TrailerItem {
  id: string;
  name: string;
  site: string;
  embedUrl: string;
  watchUrl: string;
  language?: string;
}

export interface MediaDetails extends MediaItem {
  director?: string;
  writers?: string[];
  studios?: string[];
  awards?: string;
  status?: string;
  totalSeasons?: number;
  totalEpisodes?: number;
  cast: CastMember[];
  seasons?: SeasonItem[];
  trailers: TrailerItem[];
  sources: ResolvedSource[];
  similar: MediaItem[];
  externalWatchProviders?: { name: string; type: 'flatrate' | 'rent' | 'buy' | 'free'; url?: string }[];
}

export interface ProviderManifest {
  id: string;
  name: string;
  description: string;
  version: string;
  officialUrl: string;
  docsUrl: string;
  categories: ProviderCategory[];
  capabilities: ProviderCapability[];
  authType: 'none' | 'api_key' | 'oauth' | 'server_token';
  requiresKey: boolean;
  keyConfigured: boolean;
  rateLimitPerMinute: number;
  countries: string[];
  languages: string[];
  mediaTypes: MediaType[];
  supportsDownload: boolean;
  supportsDirectPlay: boolean;
  supportsEmbed: boolean;
  hasAds: boolean;
  license: string;
  attributionRequired: string;
  priority: number;
  enabled: boolean;
  cacheTtlSeconds: number;
  syncIntervalHours: number;
}

export interface ProviderHealth {
  providerId: string;
  status: 'online' | 'degraded' | 'offline' | 'needs_key' | 'disabled';
  avgResponseMs: number;
  errorRate: number;
  totalRequests: number;
  failedRequests: number;
  catalogCount: number;
  validSourceCount: number;
  lastSyncAt: string | null;
  lastError: string | null;
  circuitOpen: boolean;
}

export interface ProviderSummary {
  manifest: ProviderManifest;
  health: ProviderHealth;
  recentLogs: { timestamp: string; level: 'info' | 'warn' | 'error'; message: string }[];
}

export interface ProviderSyncState {
  providerId: string;
  page: number;
  cursor: string | null;
  windowStart: string | null;
  windowEnd: string | null;
  lastRunAt: string | null;
  nextRunAt: string | null;
  totalImported: number;
  lastError: string | null;
  status: 'idle' | 'running' | 'ok' | 'error' | 'needs_key';
}

export interface HomeSection {
  id: string;
  title: string;
  subtitle?: string;
  cardVariant: 'poster' | 'backdrop' | 'top10' | 'continue';
  items: MediaItem[];
  totalAvailable?: number;
  hasMore?: boolean;
  supportsWindowFilter?: boolean;
  error?: string;
}

export interface CalendarEvent {
  id: string;
  date: string; // YYYY-MM-DD
  time?: string;
  title: string;
  subtitle: string;
  mediaType: MediaType;
  mediaId: string;
  providerId: string;
  posterUrl?: string;
  isFree?: boolean;
  seasonNumber?: number;
  episodeNumber?: number;
  territory?: string;
}

export interface SearchFilters {
  query?: string;
  mediaType?: MediaType | 'all';
  genre?: string;
  yearFrom?: number;
  yearTo?: number;
  minRating?: number;
  maxDuration?: number;
  language?: string;
  region?: string;
  mode?: 'watch_now' | 'full_catalog';
  releaseWindowDays?: 7 | 30 | 90;
  freeOnly?: boolean;
  adFreeOnly?: boolean;
  playableOnly?: boolean;
  providerId?: string;
  page?: number;
  limit?: number;
}

export interface RecommendationRequest {
  mood?: 'relax' | 'thrill' | 'think' | 'laugh' | 'epic' | 'classic' | 'space';
  maxMinutes?: number;
  genre?: string;
  company?: 'solo' | 'couple' | 'family' | 'friends';
  mediaType?: MediaType | 'all';
  watchedGenres?: string[];
  watchedIds?: string[];
  playableOnly?: boolean;
}

export interface WatchPartyMember {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: string;
}

export interface WatchPartyMessage {
  id: string;
  memberId: string;
  senderName: string;
  text: string;
  reaction?: string;
  timestamp: string;
}

export interface WatchPartyState {
  roomCode: string;
  mediaId: string;
  mediaTitle: string;
  hostId: string;
  isPlaying: boolean;
  currentTime: number;
  playbackRate: number;
  updatedAt: number;
  members: WatchPartyMember[];
  messages: WatchPartyMessage[];
}

export interface AdminOverview {
  totals: {
    totalUnique: number;
    movies: number;
    series: number;
    animes: number;
    shorts: number;
    episodes: number;
    playable: number;
    fullPlayableWorks: number;
    trailers: number;
    withoutSource: number;
    upcoming: number;
    freeItems: number;
    adFreeItems: number;
    activeSources: number;
    activeProviders: number;
    erroredProviders: number;
    activeWatchRooms: number;
    cacheEntries: number;
    cacheHitRate: number;
  };
  system: {
    uptimeSeconds: number;
    memoryRssMb: number;
    heapUsedMb: number;
    nodeVersion: string;
    totalApiRequests: number;
    avgLatencyMs: number;
    percentiles: { p50: number; p95: number; p99: number };
  };
  providers: ProviderSummary[];
  syncStates: ProviderSyncState[];
  timeseries: { label: string; requests: number; cacheHits: number; errors: number; avgMs: number }[];
  scheduledJobs: {
    id: string;
    name: string;
    intervalHours: number;
    lastRunAt: string | null;
    nextRunAt: string;
    status: 'idle' | 'running' | 'ok' | 'error';
  }[];
  recentLogs: { timestamp: string; providerId: string; level: 'info' | 'warn' | 'error'; message: string }[];
}

// --- LUMINA AI ENGINE Types ---
export type DeviceTier = 'basic' | 'intermediate' | 'advanced' | 'high_performance';

export type LuminaAiMode =
  | 'original'
  | 'eco'
  | 'auto'
  | 'balanced'
  | 'cinema'
  | 'ultra'
  | 'ai'
  | 'anime'
  | 'custom';

export type LuminaAudioPreset =
  | 'original'
  | 'cinema'
  | 'dialogue'
  | 'night'
  | 'headphones'
  | 'tv'
  | 'laptop'
  | 'music'
  | 'custom';

export interface DeviceProfile {
  os: string;
  browser: string;
  logicalCores: number;
  deviceMemoryGb: number | null;
  screenWidth: number;
  screenHeight: number;
  pixelRatio: number;
  estimatedRefreshHz: number;
  supportsWebGL: boolean;
  supportsWebGL2: boolean;
  supportsWebGPU: boolean;
  supportsWebCodecs: boolean;
  supportsMediaCapabilities: boolean;
  hardwareAcceleration: boolean;
  gpuRenderer: string;
  batteryLevel: number | null;
  batteryCharging: boolean | null;
  saveData: boolean;
  tier: DeviceTier;
  benchmarkMs: number;
}

export interface EnhancementSettings {
  mode: LuminaAiMode;
  upscaleFactor: 1 | 1.5 | 2;
  sharpening: number; // 0..100
  denoise: number; // 0..100
  deband: number; // 0..100
  animeLineBoost: number; // 0..100
  contrast: number; // 0..100 (50 = neutral)
  brightness: number; // 0..100 (50 = neutral)
  saturation: number; // 0..100 (50 = neutral)
  temperature: number; // 0..100 (50 = neutral)
  gamma: number; // 0..100 (50 = neutral)
  shadows: number; // 0..100 (50 = neutral)
  highlights: number; // 0..100 (50 = neutral)
  restorationMode: boolean;
  splitCompare: boolean;
  splitPosition: number; // 0..100
}

export interface AudioDspSettings {
  preset: LuminaAudioPreset;
  normalize: boolean;
  dialogueBoost: number; // 0..100
  bass: number; // -12..12 dB
  mid: number; // -12..12 dB
  treble: number; // -12..12 dB
  balance: number; // -1..1
  dynamicRangeCompression: boolean;
}

export interface PlaybackTelemetry {
  nativeWidth: number;
  nativeHeight: number;
  outputWidth: number;
  outputHeight: number;
  nativeFps: number;
  renderFps: number;
  droppedFrames: number;
  totalFrames: number;
  frameProcessMs: number;
  frameBudgetMs: number;
  bufferAheadSec: number;
  estimatedBandwidthMbps: number | null;
  estimatedDataMbPerHour: number | null;
  pipeline: 'native_video' | 'webgl2_shader' | 'css_hardware_fallback';
  corsRestricted: boolean;
  autoThrottledReason: string | null;
}
