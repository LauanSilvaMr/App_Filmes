import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ResolvedSource,
  StreamVariant,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, defaultValidateStream, type MediaProvider } from './base.ts';

interface WikimediaPage {
  pageid: number;
  title: string;
  imageinfo?: {
    url: string;
    descriptionurl?: string;
    thumburl?: string;
    mime?: string;
    width?: number;
    height?: number;
    size?: number;
    duration?: number;
    extmetadata?: Record<string, { value?: string }>;
  }[];
}

interface WikimediaQueryResponse {
  query?: {
    pages?: Record<string, WikimediaPage>;
    search?: { title: string; pageid: number }[];
  };
}

export class WikimediaCommonsProvider implements MediaProvider {
  public readonly id = 'wikimedia_commons';
  private manifest: ProviderManifest = {
    id: 'wikimedia_commons',
    name: 'Wikimedia Commons',
    description: 'Acervo aberto de filmes históricos, documentários científicos, obras educativas e curtas em WebM/Ogg com atribuição verificada.',
    version: '1.0.0',
    officialUrl: 'https://commons.wikimedia.org',
    docsUrl: 'https://www.mediawiki.org/wiki/API:Main_page',
    categories: ['catalog', 'metadata', 'streaming', 'image'],
    capabilities: ['search', 'catalog', 'details', 'streams', 'validateStream'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'BR'],
    languages: ['en', 'pt', 'fr', 'de', 'es'],
    mediaTypes: ['documentary', 'short', 'movie'],
    supportsDownload: true,
    supportsDirectPlay: true,
    supportsEmbed: false,
    hasAds: false,
    license: 'Domínio Público / CC-BY / CC-BY-SA',
    attributionRequired: 'Atribuição obrigatória ao autor e licença Wikimedia Commons',
    priority: 82,
    enabled: true,
    cacheTtlSeconds: 2400,
    syncIntervalHours: 24,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Wikimedia Commons inicializado.');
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

  private mapPage(page: WikimediaPage): { item: MediaItem; source: ResolvedSource } | null {
    const info = page.imageinfo?.[0];
    if (!info || !info.url) return null;
    const mime = (info.mime || '').toLowerCase();
    const isWebm = mime.includes('webm') || info.url.toLowerCase().endsWith('.webm');
    const isOgg = mime.includes('ogg') || info.url.toLowerCase().endsWith('.ogv');
    const isMp4 = mime.includes('mp4') || info.url.toLowerCase().endsWith('.mp4');
    if (!isWebm && !isOgg && !isMp4) return null;

    const ext = info.extmetadata || {};
    const cleanTitle = page.title.replace(/^File:/i, '').replace(/\.(webm|ogv|ogg|mp4)$/i, '').replace(/_/g, ' ');
    const author = sanitizeText(ext.Artist?.value || ext.Credit?.value || 'Colaborador Wikimedia Commons', 140);
    const licenseName = sanitizeText(ext.LicenseShortName?.value || 'Open License (Wikimedia Commons)', 80);
    const licenseUrl = ext.LicenseUrl?.value || info.descriptionurl || 'https://commons.wikimedia.org';
    const desc = sanitizeText(ext.ImageDescription?.value || ext.ObjectName?.value || `Produção audiovisual aberta disponível via Wikimedia Commons.`, 500);
    const yearMatch = (ext.DateTimeOriginal?.value || ext.DateTime?.value || cleanTitle).match(/\b(19\d\d|20\d\d)\b/);
    const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
    const resolution = info.height && info.height >= 1000 ? 1080 : info.height && info.height >= 680 ? 720 : info.height && info.height >= 440 ? 480 : 360;
    const format: StreamVariant['format'] = isWebm ? 'webm' : isMp4 ? 'mp4' : 'ogv';
    const durationMinutes = info.duration ? Math.max(1, Math.round(info.duration / 60)) : undefined;

    const license: LicenseInfo = {
      name: licenseName,
      url: licenseUrl,
      attribution: `${author} · ${licenseName} · Wikimedia Commons`,
      author,
      sourceUrl: info.descriptionurl || `https://commons.wikimedia.org/wiki/${encodeURIComponent(page.title)}`,
      allowsDirectPlay: true,
      allowsDownload: true,
      hasAds: false,
      verified: true,
    };

    const isTrailer = /\b(trailer|teaser|preview)\b/i.test(cleanTitle);
    const nativeId = encodeURIComponent(page.title);
    const item: MediaItem = {
      id: `wm:${nativeId}`,
      providerId: this.id,
      providerName: this.manifest.name,
      mediaType: durationMinutes && durationMinutes >= 40 ? 'movie' : durationMinutes && durationMinutes <= 15 ? 'short' : 'documentary',
      contentKind: isTrailer ? 'trailer' : durationMinutes && durationMinutes <= 15 ? 'short' : 'feature',
      title: sanitizeText(cleanTitle, 140),
      originalTitle: sanitizeText(cleanTitle, 140),
      synopsis: desc,
      year,
      releaseType: 'archive',
      territory: 'GLOBAL',
      durationMinutes,
      genres: ['Documentário', 'Acervo Aberto'],
      languages: ['en'],
      posterUrl: info.thumburl,
      backdropUrl: info.thumburl,
      thumbnailUrl: info.thumburl,
      qualityLabel: `${resolution}p ${format.toUpperCase()}`,
      hasAds: false,
      hasUnknownAds: false,
      isFree: true,
      isPlayable: !isTrailer,
      availability: !isTrailer ? 'free_ad_free' : 'no_source',
      externalIds: { wikimediaTitle: page.title },
      license,
      sourceUrl: license.sourceUrl,
      provenance: ['Wikimedia Commons'],
    };

    const source: ResolvedSource = {
      id: `wm-src-${page.pageid}`,
      providerId: this.id,
      providerName: this.manifest.name,
      editionName: `Arquivo ${format.toUpperCase()} Wikimedia`,
      playbackType: 'direct',
      variants: [
        {
          url: info.url,
          resolution,
          label: `${resolution}p (${format.toUpperCase()})`,
          format,
          codec: format === 'webm' ? 'VP9 / Opus' : format === 'mp4' ? 'H.264 / AAC' : 'Theora / Vorbis',
          sizeBytes: info.size,
        },
      ],
      bestResolution: resolution,
      format,
      codec: format === 'webm' ? 'VP9 / Opus' : format === 'mp4' ? 'H.264 / AAC' : 'Theora / Vorbis',
      language: 'en',
      dubbed: false,
      subtitled: false,
      subtitles: [],
      audioTracks: [{ id: 'orig', label: 'Áudio Original', language: 'en' }],
      sizeBytes: info.size,
      estimatedSpeedMs: 320,
      stabilityScore: 91,
      allowsDownload: true,
      hasAds: false,
      origin: 'open_license',
      license,
      indicators: ['direct_play'],
      score: { total: 0, stability: 0, quality: 0, language: 0, speed: 0, subtitles: 0, compatibility: 0 },
      validatedAt: new Date().toISOString(),
    };

    return { item, source };
  }

  private async searchFiles(searchTerm: string, limit = 14, page = 1): Promise<{ item: MediaItem; source: ResolvedSource }[]> {
    if (!this.manifest.enabled) return [];
    const safePage = Math.max(1, Math.min(20, page));
    const offset = (safePage - 1) * limit;
    const cacheKey = `wm:s:${searchTerm}:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const params = new URLSearchParams({
        action: 'query',
        format: 'json',
        generator: 'search',
        gsrnamespace: '6',
        gsrsearch: `${searchTerm} filetype:video`,
        gsrlimit: String(limit),
        gsroffset: String(offset),
        prop: 'imageinfo',
        iiprop: 'url|mime|size|extmetadata',
        iiurlwidth: '640',
      });

      const data = await fetchWithResilience<WikimediaQueryResponse>(
        this.id,
        `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
      );

      const pages = Object.values(data.query?.pages || {});
      const results = pages.map((p) => this.mapPage(p)).filter((x): x is { item: MediaItem; source: ResolvedSource } => x !== null);
      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, results.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, results.length);
      return results;
    });
  }

  async getCatalog(_category = 'documentary', limit = 14, page = 1): Promise<MediaItem[]> {
    const res = await this.searchFiles('documentary film OR open movie', limit, page);
    return res.map((r) => r.item);
  }

  async search(query: string, limit = 12, page = 1): Promise<MediaItem[]> {
    if (!query.trim()) return [];
    const res = await this.searchFiles(query.trim(), limit, page);
    return res.map((r) => r.item);
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled) return null;
    const decodedTitle = decodeURIComponent(nativeId);
    const cacheKey = `wm:details:${decodedTitle}`;
    const cached = globalCache.get<MediaDetails>(cacheKey);
    if (cached) return cached;

    const params = new URLSearchParams({
      action: 'query',
      format: 'json',
      titles: decodedTitle,
      prop: 'imageinfo',
      iiprop: 'url|mime|size|extmetadata',
      iiurlwidth: '960',
    });

    const data = await fetchWithResilience<WikimediaQueryResponse>(
      this.id,
      `https://commons.wikimedia.org/w/api.php?${params.toString()}`,
    );
    const page = Object.values(data.query?.pages || {})[0];
    if (!page) return null;
    const mapped = this.mapPage(page);
    if (!mapped) return null;

    const details: MediaDetails = {
      ...mapped.item,
      director: mapped.item.license?.author,
      cast: [],
      trailers: [],
      sources: [mapped.source],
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
      await fetchWithResilience(this.id, 'https://commons.wikimedia.org/w/api.php?action=query&meta=siteinfo&format=json');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
