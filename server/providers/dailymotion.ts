import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ResolvedSource,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaDetails, normalizedToMediaItem } from './normalizedAdapter.ts';

interface DailymotionVideo {
  id: string;
  title?: string;
  description?: string;
  thumbnail_720_url?: string;
  duration?: number;
  embed_url?: string;
  url?: string;
  created_time?: number;
  language?: string;
  channel?: string;
}

interface DailymotionResponse {
  list?: DailymotionVideo[];
}

export class DailymotionProvider implements MediaProvider {
  public readonly id = 'dailymotion';
  private manifest: ProviderManifest = {
    id: 'dailymotion',
    name: 'Dailymotion (Embed Oficial)',
    description: 'Busca e descoberta de vídeos e curtas oficiais no Dailymotion reproduzidos exclusivamente pelo player embed oficial.',
    version: '1.0.0',
    officialUrl: 'https://www.dailymotion.com',
    docsUrl: 'https://developers.dailymotion.com/api/',
    categories: ['catalog', 'streaming', 'trailer'],
    capabilities: ['search', 'catalog', 'details', 'streams'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'BR'],
    languages: ['pt', 'en', 'fr'],
    mediaTypes: ['movie', 'short', 'trailer'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: true,
    hasAds: true,
    license: 'Dailymotion Official Player Terms (Somente Embed Oficial)',
    attributionRequired: 'Reproduzido pelo player oficial do Dailymotion',
    priority: 76,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.dailymotion,
    syncIntervalHours: 6,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Dailymotion (Embed Oficial) inicializado.');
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

  private buildLicense(id: string): LicenseInfo {
    return {
      name: 'Dailymotion Official Embed',
      url: 'https://legal.dailymotion.com/',
      attribution: 'Dailymotion Official Player',
      sourceUrl: `https://www.dailymotion.com/video/${encodeURIComponent(id)}`,
      allowsDirectPlay: false,
      allowsDownload: false,
      hasAds: true,
      verified: true,
    };
  }

  private mapNormalized(v: DailymotionVideo): NormalizedTitle | null {
    if (!v.id || !v.title) return null;
    const embedUrl = v.embed_url && /^https:\/\/(www\.|geo\.)?dailymotion\.com\/embed\//i.test(v.embed_url)
      ? v.embed_url
      : `https://geo.dailymotion.com/player.html?video=${encodeURIComponent(v.id)}`;
    const year = v.created_time ? new Date(v.created_time * 1000).getUTCFullYear() : undefined;

    return {
      id: `dm:${v.id}`,
      source: this.id,
      type: 'movie',
      title: sanitizeText(v.title, 150),
      originalTitle: sanitizeText(v.title, 150),
      year,
      overview: sanitizeText(v.description || 'Vídeo reproduzido exclusivamente pelo player oficial do Dailymotion.', 500),
      poster: v.thumbnail_720_url,
      backdrop: v.thumbnail_720_url,
      genres: [v.channel ? sanitizeText(v.channel, 32) : 'Dailymotion'],
      externalIds: { dailymotion: v.id },
      streams: [
        {
          url: embedUrl,
          format: 'embed',
          quality: 'Embed Oficial HD',
          subtitles: [],
        },
      ],
      trailer: {
        site: 'Dailymotion',
        videoId: v.id,
        embedUrl,
        watchUrl: v.url || `https://www.dailymotion.com/video/${encodeURIComponent(v.id)}`,
        title: sanitizeText(v.title, 120),
      },
      languages: [v.language || 'pt'],
      updatedAt: new Date().toISOString(),
    };
  }

  async searchNormalized(query: string, limit = 12, page = 1): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled || !query.trim()) return [];
    const safePage = Math.max(1, Math.min(20, page));
    const cacheKey = `dm:s:${query.toLowerCase()}:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const qs = new URLSearchParams({
        search: query.trim(),
        fields: 'id,title,description,thumbnail_720_url,duration,embed_url,url,created_time,language,channel',
        limit: String(Math.min(25, Math.max(4, limit))),
        page: String(safePage),
      });
      const res = await fetchWithResilience<DailymotionResponse>(this.id, `https://api.dailymotion.com/videos?${qs.toString()}`);
      const list = (res.list || []).map((v) => this.mapNormalized(v)).filter((x): x is NormalizedTitle => x !== null);
      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, list.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, list.length);
      return list;
    });
  }

  async search(query: string, limit = 12, page = 1): Promise<MediaItem[]> {
    const list = await this.searchNormalized(query, limit, page);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: this.manifest.name,
        license: this.buildLicense(n.externalIds.dailymotion || n.id),
        sourceUrl: n.trailer?.watchUrl,
        isFree: true,
        hasAds: true,
        releaseType: 'digital',
      }),
    );
  }

  async getCatalog(topic = 'documentary short film', limit = 12, page = 1): Promise<MediaItem[]> {
    return this.search(topic, limit, page);
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled || !nativeId) return null;
    const cacheKey = `dm:det:${nativeId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://api.dailymotion.com/video/${encodeURIComponent(nativeId)}?fields=id,title,description,thumbnail_720_url,duration,embed_url,url,created_time,language,channel`;
      const v = await fetchWithResilience<DailymotionVideo>(this.id, url);
      const norm = this.mapNormalized(v);
      if (!norm) return null;
      return normalizedToMediaDetails(norm, {
        providerName: this.manifest.name,
        license: this.buildLicense(nativeId),
        sourceUrl: norm.trailer?.watchUrl,
        isFree: true,
        hasAds: true,
        origin: 'official_channel',
      });
    });
  }

  async getStreams(nativeId: string): Promise<ResolvedSource[]> {
    const det = await this.getDetails(nativeId);
    return det?.sources || [];
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, 'https://api.dailymotion.com/videos?search=cinema&fields=id,title&limit=1');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
