import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  NormalizedTitle,
  NormalizedTitleStream,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ResolvedSource,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, defaultValidateStream, type MediaProvider } from './base.ts';
import { normalizedToMediaDetails, normalizedToMediaItem } from './normalizedAdapter.ts';

interface LocResultItem {
  id?: string;
  title?: string;
  description?: string[];
  date?: string;
  image_url?: string[];
  subject?: string[];
  contributor?: string[];
  language?: string[];
  url?: string;
  resources?: {
    video?: string;
    video_stream?: string;
    url?: string;
    files?: { url?: string; mimetype?: string; height?: number; width?: number }[][];
  }[];
}

interface LocSearchResponse {
  results?: LocResultItem[];
}

interface LocItemDetailResponse {
  item?: LocResultItem;
  resources?: {
    video?: string;
    video_stream?: string;
    files?: { url?: string; mimetype?: string; height?: number; width?: number }[][];
  }[];
}

function extractLocId(rawId?: string): string {
  if (!rawId) return '';
  const m = rawId.match(/\/item\/([^/?#]+)/i);
  if (m) return m[1];
  return rawId.replace(/^https?:\/\/[^/]+\//i, '').replace(/\/+$/g, '').replace(/[^a-zA-Z0-9._-]/g, '_');
}

function extractStreamsFromResources(resources?: LocItemDetailResponse['resources']): NormalizedTitleStream[] {
  const streams: NormalizedTitleStream[] = [];
  const seen = new Set<string>();
  if (!Array.isArray(resources)) return streams;

  const pushUrl = (rawUrl?: string, height?: number, mime?: string) => {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    const url = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl.replace(/^http:\/\//i, 'https://');
    if (!/^https:\/\//i.test(url) || seen.has(url)) return;
    const lower = url.toLowerCase();
    const isHls = lower.includes('.m3u8') || (mime || '').includes('mpegurl');
    const isMp4 = lower.endsWith('.mp4') || (mime || '').includes('video/mp4');
    const isWebm = lower.endsWith('.webm') || (mime || '').includes('video/webm');
    if (!isHls && !isMp4 && !isWebm) return;
    seen.add(url);
    const quality = isHls ? 'HLS Auto' : height && height >= 720 ? `${height}p` : lower.includes('1080') ? '1080p' : lower.includes('720') ? '720p' : '480p (MP4)';
    streams.push({
      url,
      format: isHls ? 'hls' : isWebm ? 'webm' : 'mp4',
      quality,
      subtitles: [],
    });
  };

  for (const res of resources) {
    pushUrl(res.video_stream, 720);
    pushUrl(res.video, 720);
    if (Array.isArray(res.files)) {
      for (const group of res.files) {
        if (!Array.isArray(group)) continue;
        for (const f of group) {
          pushUrl(f.url, f.height, f.mimetype);
        }
      }
    }
  }
  return streams.slice(0, 6);
}

export class LibraryOfCongressProvider implements MediaProvider {
  public readonly id = 'library_of_congress';
  private manifest: ProviderManifest = {
    id: 'library_of_congress',
    name: 'Library of Congress',
    description: 'Acervo histórico oficial de filmes e vídeos em domínio público da Biblioteca do Congresso dos EUA com extração direta de MP4/HLS.',
    version: '1.0.0',
    officialUrl: 'https://www.loc.gov/film-and-videos/',
    docsUrl: 'https://www.loc.gov/apis/json-and-yaml/',
    categories: ['catalog', 'metadata', 'streaming'],
    capabilities: ['search', 'catalog', 'details', 'streams', 'validateStream'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 20,
    countries: ['US', 'GLOBAL'],
    languages: ['en'],
    mediaTypes: ['movie', 'short'],
    supportsDownload: true,
    supportsDirectPlay: true,
    supportsEmbed: false,
    hasAds: false,
    license: 'Domínio Público / Acervo Biblioteca do Congresso (LOC)',
    attributionRequired: 'Acervo audiovisual da Library of Congress (loc.gov)',
    priority: 87,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.library_of_congress,
    syncIntervalHours: 24,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Library of Congress inicializado.');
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

  private buildLicense(locId: string, author?: string): LicenseInfo {
    return {
      name: 'Domínio Público / Library of Congress',
      url: 'https://www.loc.gov/legal/',
      attribution: `${author || 'Library of Congress'} (loc.gov)`,
      author: author || 'Library of Congress',
      sourceUrl: `https://www.loc.gov/item/${encodeURIComponent(locId)}/`,
      allowsDirectPlay: true,
      allowsDownload: true,
      hasAds: false,
      verified: true,
    };
  }

  private mapNormalized(item: LocResultItem, extraResources?: LocItemDetailResponse['resources']): NormalizedTitle | null {
    const locId = extractLocId(item.id || item.url);
    if (!locId || !item.title) return null;
    const textBlob = `${item.title} ${(item.subject || []).join(' ')} ${(item.description || []).join(' ')}`.toLowerCase();
    if (
      /\b(documentary|documentaries|document[aá]rio|non-?fiction|educational|educacional|reportage|reportagem|actuality|newsreel|lecture|speech|webcast|symposium|book festival|interview|press conference|collection guide)\b/i.test(
        textBlob,
      )
    ) {
      return null;
    }
    const yearMatch = (item.date || '').match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
    const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
    const rawPoster = item.image_url?.find((u) => /^https?:\/\//i.test(u) || u.startsWith('//'));
    const poster = rawPoster ? (rawPoster.startsWith('//') ? `https:${rawPoster}` : rawPoster.replace(/^http:\/\//i, 'https://')) : undefined;
    const streams = extractStreamsFromResources(extraResources || item.resources);

    return {
      id: `loc:${locId}`,
      source: this.id,
      type: 'movie',
      title: sanitizeText(item.title, 160),
      originalTitle: sanitizeText(item.title, 160),
      year,
      overview: sanitizeText(item.description?.join(' ') || 'Filme restaurado da coleção National Screening Room (Library of Congress).', 700),
      poster,
      backdrop: poster,
      genres: (item.subject || ['National Screening Room', 'Clássico']).slice(0, 4).map((g) => sanitizeText(g, 36)),
      externalIds: { loc: locId },
      streams,
      country: 'US',
      languages: (item.language || ['en']).slice(0, 3),
      updatedAt: new Date().toISOString(),
    };
  }

  async getNormalizedCatalog(limit = 16, page = 1, query = ''): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled) return [];
    const safePage = Math.max(1, Math.min(20, page));
    const cacheKey = `loc:nsr:${query.toLowerCase()}:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const params = new URLSearchParams({
        fo: 'json',
        c: String(Math.min(40, Math.max(12, limit * 2))),
        sp: String(safePage),
        fa: 'online-format:video',
      });
      if (query.trim()) params.set('q', query.trim());
      // Coleção curada National Screening Room (formato film-and-videos)
      const baseEndpoint = query.trim()
        ? 'https://www.loc.gov/film-and-videos/'
        : 'https://www.loc.gov/collections/national-screening-room/';
      const url = `${baseEndpoint}?${params.toString()}`;
      const res = await fetchWithResilience<LocSearchResponse>(this.id, url, {}, 12000);
      const list = (res.results || [])
        .map((r) => this.mapNormalized(r))
        .filter((x): x is NormalizedTitle => x !== null)
        .slice(0, limit);

      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, list.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, list.length);
      return list;
    });
  }

  async getCatalog(_category = 'films', limit = 16, page = 1): Promise<MediaItem[]> {
    const normalized = await this.getNormalizedCatalog(limit, page);
    return normalized.map((n) => {
      const lic = this.buildLicense(n.externalIds.loc || n.id);
      const item = normalizedToMediaItem(n, {
        providerName: this.manifest.name,
        license: lic,
        sourceUrl: lic.sourceUrl,
        isFree: true,
        hasAds: false,
        releaseType: 'archive',
        publicDomainVerified: true,
      });
      // LOC search items resolve MP4/HLS streams on detail fetch
      return {
        ...item,
        isPlayable: true,
        availability: 'free_ad_free',
        qualityLabel: n.streams[0]?.quality || 'MP4 / HLS',
      };
    });
  }

  async search(query: string, limit = 14, page = 1): Promise<MediaItem[]> {
    if (!query.trim()) return [];
    const normalized = await this.getNormalizedCatalog(limit, page, query.trim());
    return normalized.map((n) => {
      const lic = this.buildLicense(n.externalIds.loc || n.id);
      const item = normalizedToMediaItem(n, {
        providerName: this.manifest.name,
        license: lic,
        sourceUrl: lic.sourceUrl,
        isFree: true,
        hasAds: false,
        releaseType: 'archive',
        publicDomainVerified: true,
      });
      return {
        ...item,
        isPlayable: true,
        availability: 'free_ad_free',
        qualityLabel: n.streams[0]?.quality || 'MP4 / HLS',
      };
    });
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled || !nativeId) return null;
    const cacheKey = `loc:det:${nativeId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://www.loc.gov/item/${encodeURIComponent(nativeId)}/?fo=json`;
      const res = await fetchWithResilience<LocItemDetailResponse>(this.id, url, {}, 12000);
      if (!res.item) return null;
      const norm = this.mapNormalized(res.item, res.resources);
      if (!norm) return null;
      const author = res.item.contributor?.[0];
      const lic = this.buildLicense(nativeId, author);
      return normalizedToMediaDetails(norm, {
        providerName: this.manifest.name,
        license: lic,
        sourceUrl: lic.sourceUrl,
        isFree: true,
        hasAds: false,
        director: author,
        origin: 'public_domain',
        publicDomainVerified: true,
      });
    });
  }

  async getStreams(nativeId: string): Promise<ResolvedSource[]> {
    const det = await this.getDetails(nativeId);
    return det?.sources || [];
  }

  async validateStream(url: string) {
    return defaultValidateStream(url);
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, 'https://www.loc.gov/film-and-videos/?fo=json&c=1');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
