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

interface NasaItem {
  href: string; // collection.json URL
  data?: {
    nasa_id: string;
    title: string;
    description?: string;
    date_created?: string;
    center?: string;
    keywords?: string[];
  }[];
  links?: { href: string; rel: string; render?: string }[];
}

interface NasaSearchResponse {
  collection?: {
    items?: NasaItem[];
  };
}

export class NasaProvider implements MediaProvider {
  public readonly id = 'nasa';
  private manifest: ProviderManifest = {
    id: 'nasa',
    name: 'NASA Video Archive',
    description: 'Documentários espaciais, missões históricas, telescópio James Webb e vídeos em alta definição em domínio público da NASA.',
    version: '1.0.0',
    officialUrl: 'https://images.nasa.gov',
    docsUrl: 'https://images.nasa.gov/docs/images.nasa.gov_api_docs.pdf',
    categories: ['catalog', 'metadata', 'streaming', 'subtitle'],
    capabilities: ['search', 'catalog', 'details', 'streams', 'subtitles', 'validateStream'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'BR'],
    languages: ['en'],
    mediaTypes: ['documentary', 'short'],
    supportsDownload: true,
    supportsDirectPlay: true,
    supportsEmbed: false,
    hasAds: false,
    license: 'Domínio Público (NASA Media Guidelines)',
    attributionRequired: 'Crédito: NASA (images.nasa.gov)',
    priority: 88,
    enabled: true,
    cacheTtlSeconds: 3600,
    syncIntervalHours: 24,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor NASA Video Archive inicializado.');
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

  private mapItem(entry: NasaItem): MediaItem | null {
    const d = entry.data?.[0];
    if (!d?.nasa_id || !d?.title) return null;
    const preview = entry.links?.find((l) => l.rel === 'preview')?.href;
    const year = d.date_created ? parseInt(d.date_created.slice(0, 4), 10) : undefined;
    const license: LicenseInfo = {
      name: 'Domínio Público (NASA)',
      url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      attribution: `NASA ${d.center ? `(${d.center})` : ''}`.trim(),
      author: `NASA ${d.center || ''}`.trim(),
      sourceUrl: `https://images.nasa.gov/details/${encodeURIComponent(d.nasa_id)}`,
      allowsDirectPlay: true,
      allowsDownload: true,
      hasAds: false,
      verified: true,
    };

    return {
      id: `nasa:${d.nasa_id}`,
      providerId: this.id,
      providerName: this.manifest.name,
      mediaType: 'documentary',
      contentKind: 'scientific',
      title: sanitizeText(d.title, 150),
      originalTitle: sanitizeText(d.title, 150),
      synopsis: sanitizeText(d.description || 'Produção audiovisual oficial do acervo científico aberto da NASA.', 420),
      year: year && year >= 1958 ? year : undefined,
      releaseDate: d.date_created?.slice(0, 10),
      releaseType: 'digital',
      territory: 'GLOBAL',
      genres: ['Documentário', 'Ciência e Espaço'],
      languages: ['en'],
      posterUrl: preview,
      backdropUrl: preview,
      thumbnailUrl: preview,
      qualityLabel: 'HD MP4',
      hasAds: false,
      hasUnknownAds: false,
      isFree: true,
      isPlayable: true,
      availability: 'free_ad_free',
      externalIds: { nasaId: d.nasa_id },
      license,
      sourceUrl: license.sourceUrl,
      provenance: ['NASA Image & Video Library'],
    };
  }

  async getCatalog(topic = '', limit = 18, page = 1): Promise<MediaItem[]> {
    const topics = ['apollo', 'mars', 'james webb', 'hubble', 'artemis', 'earth', 'moon', 'iss', 'jupiter', 'nebula'];
    const effectiveTopic = topic && !topic.includes('James Webb Apollo') && !topic.includes('space earth cosmos')
      ? topic
      : topics[(Math.max(1, page) - 1) % topics.length];
    return this.search(effectiveTopic, limit, 1 + Math.floor((Math.max(1, page) - 1) / topics.length));
  }

  async search(query: string, limit = 14, page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled || !query.trim()) return [];
    const safePage = Math.max(1, Math.min(25, page));
    const cacheKey = `nasa:s:${query.toLowerCase()}:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://images-api.nasa.gov/search?q=${encodeURIComponent(query)}&media_type=video&page_size=${limit}&page=${safePage}`;
      const res = await fetchWithResilience<NasaSearchResponse>(this.id, url);
      const items = (res.collection?.items || []).map((it) => this.mapItem(it)).filter((x): x is MediaItem => x !== null);
      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, items.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, items.length);
      return items;
    });
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled) return null;
    const cacheKey = `nasa:details:${nativeId}`;
    const cached = globalCache.get<MediaDetails>(cacheKey);
    if (cached) return cached;

    const searchRes = await fetchWithResilience<NasaSearchResponse>(
      this.id,
      `https://images-api.nasa.gov/search?nasa_id=${encodeURIComponent(nativeId)}`,
    );
    const entry = searchRes.collection?.items?.[0];
    if (!entry) return null;
    const mapped = this.mapItem(entry);
    if (!mapped) return null;

    const assetList = await fetchWithResilience<string[]>(
      this.id,
      `https://images-assets.nasa.gov/video/${encodeURIComponent(nativeId)}/collection.json`,
    ).catch(() => [] as string[]);

    const mp4Urls = assetList.filter((u) => /\.mp4$/i.test(u));
    const captionUrls = assetList.filter((u) => /\.(vtt|srt)$/i.test(u));

    const variants: StreamVariant[] = [];
    for (const u of mp4Urls) {
      const lower = u.toLowerCase();
      let resolution = 720;
      if (lower.includes('orig')) resolution = 1080;
      else if (lower.includes('medium')) resolution = 720;
      else if (lower.includes('mobile') || lower.includes('small')) resolution = 480;
      else if (lower.includes('preview')) continue;
      if (variants.some((v) => v.resolution === resolution)) continue;
      variants.push({
        url: u.replace(/^http:\/\//i, 'https://'),
        resolution,
        label: `${resolution}p (MP4 NASA)`,
        format: 'mp4',
        codec: 'H.264 / AAC',
      });
    }
    variants.sort((a, b) => b.resolution - a.resolution);

    const subtitles: SubtitleTrack[] = captionUrls.slice(0, 4).map((u, idx) => ({
      id: `nasa-sub-${idx}`,
      label: 'Inglês (CC)',
      language: 'en',
      format: u.toLowerCase().endsWith('.srt') ? 'srt' : 'vtt',
      url: u.replace(/^http:\/\//i, 'https://'),
      providerId: this.id,
    }));

    const sources: ResolvedSource[] =
      variants.length > 0
        ? [
            {
              id: `nasa-src-${nativeId}`,
              providerId: this.id,
              providerName: this.manifest.name,
              editionName: 'Master Oficial NASA',
              playbackType: 'direct',
              variants,
              bestResolution: variants[0].resolution,
              format: 'mp4',
              codec: 'H.264 / AAC',
              language: 'en',
              dubbed: false,
              subtitled: subtitles.length > 0,
              subtitles,
              audioTracks: [{ id: 'en', label: 'Inglês (Original)', language: 'en' }],
              estimatedSpeedMs: 210,
              stabilityScore: 97,
              allowsDownload: true,
              hasAds: false,
              origin: 'public_domain',
              license: mapped.license!,
              indicators: ['direct_play', 'most_stable', 'best_quality'],
              score: { total: 0, stability: 0, quality: 0, language: 0, speed: 0, subtitles: 0, compatibility: 0 },
              validatedAt: new Date().toISOString(),
            },
          ]
        : [];

    const details: MediaDetails = {
      ...mapped,
      isPlayable: sources.length > 0,
      availability: sources.length > 0 ? 'free_ad_free' : 'no_source',
      director: mapped.license?.author,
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
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, 'https://images-api.nasa.gov/search?q=apollo&media_type=video&page_size=1');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
