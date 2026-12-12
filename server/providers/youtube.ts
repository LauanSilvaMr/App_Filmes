import { z } from 'zod';
import type {
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  TrailerItem,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText, validateExternalUrl } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

const YouTubeSearchSchema = z.object({
  items: z
    .array(
      z.object({
        id: z.object({ videoId: z.string().optional() }).optional(),
        snippet: z
          .object({
            title: z.string().optional(),
            channelTitle: z.string().optional(),
            publishedAt: z.string().optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

export class YouTubeProvider implements MediaProvider {
  public readonly id = 'youtube';
  private manifest: ProviderManifest = {
    id: 'youtube',
    name: 'YouTube Data API v3 (Trailers Oficiais)',
    description:
      'Fallback de trailers oficiais (KinoCheck → TMDB → YouTube Data v3) reproduzidos exclusivamente no player oficial incorporado do YouTube. Em standby sem YOUTUBE_API_KEY.',
    version: '3.0.0',
    officialUrl: 'https://www.youtube.com',
    docsUrl: 'https://developers.google.com/youtube/v3',
    categories: ['trailer'],
    capabilities: ['trailers'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.YOUTUBE_API_KEY),
    rateLimitPerMinute: 40,
    countries: ['BR', 'GLOBAL'],
    languages: ['pt-BR', 'en'],
    mediaTypes: ['movie', 'series', 'anime', 'trailer'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: true,
    hasAds: false,
    license: 'YouTube Data API v3 / Official YouTube Embed',
    attributionRequired: 'Trailers oficiais via YouTube (player oficial incorporado)',
    priority: 79,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.youtube,
    syncIntervalHours: 24,
  };

  private getApiKey(): string {
    return (process.env.YOUTUBE_API_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'YouTube Data API v3 ativo como fallback de trailers oficiais (embed).'
        : 'YouTube Data API v3 em standby (defina YOUTUBE_API_KEY no servidor para ativar).',
    );
  }

  getManifest(): ProviderManifest {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    return { ...this.manifest };
  }

  updateConfig(patch: Partial<Pick<ProviderManifest, 'enabled' | 'priority' | 'syncIntervalHours'>>): void {
    this.manifest = { ...this.manifest, ...patch };
  }

  getCapabilities(): ProviderCapability[] {
    return [...this.manifest.capabilities];
  }

  async searchOfficialTrailer(title: string, year?: number): Promise<TrailerItem[]> {
    const key = this.getApiKey();
    if (!this.manifest.enabled || !key || !title.trim()) return [];
    const q = `${title.trim()}${year ? ` ${year}` : ''} official trailer`;
    const cacheKey = `yt:trailer:${q.toLowerCase()}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const qs = new URLSearchParams({
        part: 'snippet',
        type: 'video',
        videoEmbeddable: 'true',
        maxResults: '3',
        relevanceLanguage: 'pt',
        q,
        key,
      });
      const raw = await fetchWithResilience<unknown>(
        this.id,
        `https://www.googleapis.com/youtube/v3/search?${qs.toString()}`,
      );
      const parsed = YouTubeSearchSchema.safeParse(raw);
      if (!parsed.success) return [];

      const trailers: TrailerItem[] = [];
      for (const item of parsed.data.items || []) {
        const videoId = item.id?.videoId;
        if (!videoId || !/^[A-Za-z0-9_-]{6,20}$/.test(videoId)) continue;
        const embedUrl = `https://www.youtube.com/embed/${encodeURIComponent(videoId)}?rel=0`;
        const watchUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`;
        if (!validateExternalUrl(embedUrl).valid) continue;
        trailers.push({
          id: `yt-${videoId}`,
          name: sanitizeText(item.snippet?.title || `Trailer Oficial — ${title}`, 120),
          site: 'YouTube',
          embedUrl,
          watchUrl,
        });
      }
      if (trailers.length > 0) getProviderMetrics(this.id).catalogCount += 1;
      return trailers;
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    if (!this.manifest.enabled || !this.manifest.keyConfigured) return buildProviderHealth(this.manifest);
    try {
      await this.searchOfficialTrailer('Dune', 2024);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}

export { YouTubeProvider as YouTubeDataProvider };
