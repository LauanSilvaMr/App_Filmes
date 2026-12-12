import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ResolvedSource,
  StreamVariant,
  SubtitleTrack,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, defaultValidateStream, type MediaProvider } from './base.ts';

interface PeerTubeVideo {
  id: number;
  uuid: string;
  name: string;
  description?: string;
  truncatedDescription?: string;
  duration: number;
  views?: number;
  likes?: number;
  publishedAt?: string;
  thumbnailPath?: string;
  previewPath?: string;
  url?: string;
  embedPath?: string;
  category?: { id: number; label: string };
  licence?: { id: number; label: string };
  language?: { id: string; label: string };
  privacy?: { id: number; label: string };
  tags?: string[];
  channel?: { displayName?: string; name?: string };
  account?: { displayName?: string; name?: string };
  files?: {
    resolution?: { id: number; label: string };
    size?: number;
    fileUrl?: string;
    fileDownloadUrl?: string;
  }[];
  streamingPlaylists?: {
    id: number;
    type: number;
    playlistUrl: string;
    files?: {
      resolution?: { id: number; label: string };
      size?: number;
      fileUrl?: string;
    }[];
  }[];
}

interface PeerTubeListResponse {
  data?: PeerTubeVideo[];
}

interface PeerTubeCaptionsResponse {
  data?: {
    language: { id: string; label: string };
    captionPath: string;
  }[];
}

const DEFAULT_INSTANCES = (process.env.PEERTUBE_INSTANCES || 'https://framatube.org,https://tilvids.com,https://spectra.video')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter((s) => s.startsWith('https://'));

export class PeerTubeProvider implements MediaProvider {
  public readonly id = 'peertube';
  private instances: string[] = [...DEFAULT_INSTANCES];

  private manifest: ProviderManifest = {
    id: 'peertube',
    name: 'PeerTube Fediverso',
    description: 'Filmes independentes, curtas de ficção e animações de instâncias PeerTube aprovadas com HLS e legendas.',
    version: '1.0.0',
    officialUrl: 'https://joinpeertube.org',
    docsUrl: 'https://docs.joinpeertube.org/api-rest-reference.html',
    categories: ['catalog', 'metadata', 'streaming', 'subtitle'],
    capabilities: ['search', 'trending', 'catalog', 'details', 'streams', 'subtitles', 'validateStream'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'BR', 'FR', 'US'],
    languages: ['en', 'fr', 'pt', 'es'],
    mediaTypes: ['movie', 'short', 'series'],
    supportsDownload: true,
    supportsDirectPlay: true,
    supportsEmbed: true,
    hasAds: false,
    license: 'Creative Commons / Licenças Abertas PeerTube',
    attributionRequired: 'Atribuição ao canal e instância PeerTube de origem',
    priority: 86,
    enabled: true,
    cacheTtlSeconds: 1200,
    syncIntervalHours: 6,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', `PeerTube inicializado com ${this.instances.length} instâncias aprovadas.`);
  }

  getManifest(): ProviderManifest {
    return { ...this.manifest };
  }

  getInstances(): string[] {
    return [...this.instances];
  }

  updateConfig(patch: Partial<Pick<ProviderManifest, 'enabled' | 'priority' | 'syncIntervalHours'>>): void {
    this.manifest = { ...this.manifest, ...patch };
  }

  getCapabilities(): ProviderCapability[] {
    return [...this.manifest.capabilities];
  }

  private mapVideo(host: string, video: PeerTubeVideo): MediaItem | null {
    if (!video.uuid || !video.name) return null;
    if (video.privacy && video.privacy.id !== 1) return null; // public only
    const categoryId = video.category?.id;
    const categoryLabel = video.category?.label || 'Filmes';
    const textBlob = `${video.name} ${categoryLabel} ${(video.tags || []).join(' ')}`.toLowerCase();
    // Só categorias Filmes (id 2), Animação ou Séries de ficção — descartar documentários, palestras, tutoriais, podcasts e clipes musicais
    const isCinemaCategory =
      categoryId === 2 ||
      /\b(film|films|movie|cinema|animation|animação|series|série|short film|curta|fiction|ficção|sci-?fi|horror|comedy|drama)\b/i.test(textBlob);
    const isExcluded =
      /[✯❊★☆▶►]|(\b(documentary|documentaries|document[aá]rio|non-?fiction|n[aã]o-?fic[cç][aã]o|educational|educacional|reportage|reportagem|actuality|lecture|conference|keynote|webinar|tutorial|podcast|vlog|unboxing|gameplay|music video|newsreel|interview|hdrip|camrip|bluray|watch free|full movie free|online\s+free|assistir online|filme completo dublado)\b)|^\s*online\b/i.test(
        textBlob,
      );
    if (!isCinemaCategory || isExcluded) return null;

    const hostKey = new URL(host).hostname;
    const thumb = video.previewPath ? `${host}${video.previewPath}` : video.thumbnailPath ? `${host}${video.thumbnailPath}` : undefined;
    const year = video.publishedAt ? parseInt(video.publishedAt.slice(0, 4), 10) : undefined;
    const author = video.channel?.displayName || video.account?.displayName || hostKey;
    const licenceLabel = video.licence?.label || 'Licença Aberta PeerTube';

    const license: LicenseInfo = {
      name: licenceLabel,
      url: video.url || `${host}/w/${video.uuid}`,
      attribution: `${author} (${hostKey}) · ${licenceLabel}`,
      author,
      sourceUrl: video.url || `${host}/w/${video.uuid}`,
      allowsDirectPlay: true,
      allowsDownload: true,
      hasAds: false,
      verified: true,
    };

    const durationMinutes = video.duration ? Math.max(1, Math.round(video.duration / 60)) : undefined;
    const isTrailer = /\b(trailer|teaser|preview)\b/i.test(video.name);
    const isPt = (video.language?.id || '').toLowerCase().startsWith('pt');
    const contentKind: MediaItem['contentKind'] = isTrailer
      ? 'trailer'
      : durationMinutes && durationMinutes < 20
        ? 'short'
        : 'feature';

    return {
      id: `pt:${hostKey}:${video.uuid}`,
      providerId: this.id,
      providerName: `${this.manifest.name} (${hostKey})`,
      mediaType: /\b(series|série|episode|episódio)\b/i.test(textBlob)
        ? 'series'
        : durationMinutes && durationMinutes >= 40
          ? 'movie'
          : 'short',
      contentKind,
      title: sanitizeText(video.name, 160),
      originalTitle: sanitizeText(video.name, 160),
      synopsis: sanitizeText(video.description || video.truncatedDescription || `Produção independente publicada em ${hostKey}.`, 500),
      year: year && year >= 1990 ? year : undefined,
      releaseDate: video.publishedAt?.slice(0, 10),
      releaseType: 'digital',
      territory: isPt ? 'BR' : 'GLOBAL',
      durationMinutes,
      genres: [categoryLabel, 'Independente'].slice(0, 3),
      languages: [video.language?.id || 'en'],
      hasPortugueseAudio: isPt,
      posterUrl: thumb,
      backdropUrl: thumb,
      thumbnailUrl: thumb,
      qualityLabel: 'HLS / HD',
      hasAds: false,
      hasUnknownAds: false,
      isFree: true,
      isPlayable: !isTrailer,
      availability: !isTrailer ? 'free_ad_free' : 'no_source',
      externalIds: { peertubeUuid: video.uuid, peertubeHost: hostKey },
      license,
      sourceUrl: video.url || `${host}/w/${video.uuid}`,
      provenance: [`PeerTube (${hostKey})`],
    };
  }

  async getTrending(limit = 18, page = 1, sort: '-views' | '-publishedAt' = '-views'): Promise<MediaItem[]> {
    if (!this.manifest.enabled) return [];
    const safePage = Math.max(1, Math.min(25, page));
    const cacheKey = `pt:trending:${limit}:p${safePage}:${sort}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const perInstance = Math.max(5, Math.ceil(limit / Math.max(1, this.instances.length)));
      const start = (safePage - 1) * perInstance;
      const settled = await Promise.allSettled(
        this.instances.map(async (host) => {
          // categoryOneOf=2 corresponde a "Films" na taxonomia oficial do PeerTube
          const res = await fetchWithResilience<PeerTubeListResponse>(
            this.id,
            `${host}/api/v1/videos?count=${Math.max(8, perInstance * 2)}&start=${start}&sort=${sort}&categoryOneOf=2&nsfw=false`,
          );
          return (res.data || []).map((v) => this.mapVideo(host, v)).filter((x): x is MediaItem => x !== null);
        }),
      );

      const items = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : [])).slice(0, limit);
      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, items.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, items.filter((i) => i.isPlayable).length);
      return items;
    });
  }

  async getCatalog(category = 'trending', limit = 18, page = 1): Promise<MediaItem[]> {
    if (category === 'recent') {
      return this.getTrending(limit, page, '-publishedAt');
    }
    return this.getTrending(limit, page, '-views');
  }

  async search(query: string, limit = 10): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !query.trim()) return [];
    const cacheKey = `pt:search:${query.toLowerCase()}:${limit}`;
    const cached = globalCache.get<MediaItem[]>(cacheKey);
    if (cached) return cached;

    const settled = await Promise.allSettled(
      this.instances.slice(0, 2).map(async (host) => {
        const res = await fetchWithResilience<PeerTubeListResponse>(
          this.id,
          `${host}/api/v1/search/videos?search=${encodeURIComponent(query)}&count=${Math.max(6, limit)}&categoryOneOf=2&nsfw=false`,
        );
        return (res.data || []).map((v) => this.mapVideo(host, v)).filter((x): x is MediaItem => x !== null);
      }),
    );

    const items = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : [])).slice(0, limit);
    globalCache.set(cacheKey, items, this.manifest.cacheTtlSeconds);
    return items;
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled) return null;
    const [hostKey, uuid] = nativeId.split(':');
    if (!hostKey || !uuid) return null;
    const matchedHost = this.instances.find((h) => new URL(h).hostname === hostKey);
    if (!matchedHost) return null; // Only allow approved instances

    const cacheKey = `pt:details:${nativeId}`;
    const cached = globalCache.get<MediaDetails>(cacheKey);
    if (cached) return cached;

    const video = await fetchWithResilience<PeerTubeVideo>(this.id, `${matchedHost}/api/v1/videos/${encodeURIComponent(uuid)}`);
    const mapped = this.mapVideo(matchedHost, video);
    if (!mapped) return null;

    let subtitles: SubtitleTrack[] = [];
    try {
      const capRes = await fetchWithResilience<PeerTubeCaptionsResponse>(
        this.id,
        `${matchedHost}/api/v1/videos/${encodeURIComponent(uuid)}/captions`,
      );
      subtitles = (capRes.data || []).map((c, idx) => ({
        id: `pt-cap-${idx}`,
        label: c.language.label || c.language.id,
        language: c.language.id,
        format: 'vtt',
        url: `${matchedHost}${c.captionPath}`,
        providerId: this.id,
      }));
    } catch {
      subtitles = [];
    }

    const variants: StreamVariant[] = [];
    const hlsPlaylist = video.streamingPlaylists?.[0];
    if (hlsPlaylist?.playlistUrl) {
      const maxHlsRes = Math.max(
        720,
        ...(hlsPlaylist.files || []).map((f) => f.resolution?.id || 720),
      );
      variants.push({
        url: hlsPlaylist.playlistUrl,
        resolution: maxHlsRes,
        label: `HLS Adaptativo (até ${maxHlsRes}p)`,
        format: 'hls',
        codec: 'H.264 / AAC',
      });
    }

    const directFiles = [...(video.files || []), ...(hlsPlaylist?.files || [])];
    const seenRes = new Set<number>();
    for (const f of directFiles) {
      const url = f.fileUrl;
      const res = f.resolution?.id || 0;
      if (!url || res <= 0 || seenRes.has(res)) continue;
      seenRes.add(res);
      variants.push({
        url,
        resolution: res,
        label: `${res}p (MP4)`,
        format: 'mp4',
        codec: 'H.264 / AAC',
        sizeBytes: f.size,
      });
    }

    const sources: ResolvedSource[] = [];
    if (variants.length > 0) {
      const bestRes = Math.max(...variants.map((v) => v.resolution));
      const hasHls = variants.some((v) => v.format === 'hls');
      const lang = video.language?.id || 'en';
      sources.push({
        id: `pt-src-${uuid}`,
        providerId: this.id,
        providerName: `PeerTube · ${hostKey}`,
        editionName: hasHls ? 'Stream HLS Adaptativo (Sem P2P)' : 'MP4 Direto',
        playbackType: hasHls ? 'hls' : 'direct',
        variants,
        bestResolution: bestRes,
        format: hasHls ? 'hls' : 'mp4',
        codec: 'H.264 / AAC',
        language: lang,
        dubbed: lang.toLowerCase().startsWith('pt'),
        subtitled: subtitles.length > 0,
        subtitles,
        audioTracks: [{ id: 'default', label: video.language?.label || 'Original', language: lang }],
        estimatedSpeedMs: 240,
        stabilityScore: 90,
        allowsDownload: true,
        hasAds: false,
        origin: 'independent',
        license: mapped.license!,
        indicators: hasHls ? ['best_quality'] : ['direct_play'],
        score: { total: 0, stability: 0, quality: 0, language: 0, speed: 0, subtitles: 0, compatibility: 0 },
        validatedAt: new Date().toISOString(),
      });
    }

    const details: MediaDetails = {
      ...mapped,
      isPlayable: sources.length > 0,
      availability: sources.length > 0 ? 'free_ad_free' : 'no_source',
      director: video.channel?.displayName || video.account?.displayName,
      cast: [],
      trailers: [],
      sources,
      similar: [],
    };

    globalCache.set(cacheKey, details, this.manifest.cacheTtlSeconds);
    return details;
  }

  async getStreams(nativeId: string): Promise<ResolvedSource[]> {
    const details = await this.getDetails(nativeId);
    return details?.sources || [];
  }

  async validateStream(url: string) {
    return defaultValidateStream(url);
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled || this.instances.length === 0) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, `${this.instances[0]}/api/v1/videos?count=1`);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
