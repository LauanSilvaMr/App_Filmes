import type {
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

interface FanartImageEntry {
  url?: string;
  lang?: string;
  likes?: string;
}

interface FanartResponse {
  hdmovielogo?: FanartImageEntry[];
  hdtvlogo?: FanartImageEntry[];
  clearlogo?: FanartImageEntry[];
  moviebanner?: FanartImageEntry[];
  tvbanner?: FanartImageEntry[];
  moviebackground?: FanartImageEntry[];
  showbackground?: FanartImageEntry[];
}

export interface FanartArtwork {
  logoUrl?: string;
  bannerUrl?: string;
  backdropUrl?: string;
}

function pickBestArtwork(list?: FanartImageEntry[]): string | undefined {
  if (!Array.isArray(list) || list.length === 0) return undefined;
  const pt = list.find((i) => i.lang === 'pt' && i.url);
  if (pt?.url) return pt.url;
  const en = list.find((i) => i.lang === 'en' && i.url);
  if (en?.url) return en.url;
  return list.find((i) => i.url)?.url;
}

export class FanartProvider implements MediaProvider {
  public readonly id = 'fanart';
  private manifest: ProviderManifest = {
    id: 'fanart',
    name: 'Fanart.tv (Logos & Banners HD)',
    description: 'Enriquecimento opcional de logos transparentes, banners e fundos em alta resolução para filmes e séries (ativa com FANART_API_KEY).',
    version: '3.0.0',
    officialUrl: 'https://fanart.tv',
    docsUrl: 'https://fanarttv.docs.apiary.io/',
    categories: ['image'],
    capabilities: ['images'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.FANART_API_KEY),
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'BR'],
    languages: ['pt', 'en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Fanart.tv API v3',
    attributionRequired: 'Logos e artes HD cortesia de Fanart.tv',
    priority: 77,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.fanart, // 7 days
    syncIntervalHours: 168,
  };

  private getApiKey(): string {
    return (process.env.FANART_API_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'Fanart.tv ativo para logos e banners HD.'
        : 'Fanart.tv em standby (defina FANART_API_KEY no servidor para logos/banners HD).',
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

  async getArtwork(params: {
    mediaType: 'movie' | 'series';
    tmdbId?: string;
    imdbId?: string;
  }): Promise<FanartArtwork | null> {
    const apiKey = this.getApiKey();
    if (!this.manifest.enabled || !apiKey) return null;
    const lookupId = params.mediaType === 'movie' ? params.tmdbId || params.imdbId : params.tmdbId;
    if (!lookupId) return null;

    const bucket = params.mediaType === 'series' ? 'tv' : 'movies';
    const cacheKey = `fanart:${bucket}:${lookupId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://webservice.fanart.tv/v3/${bucket}/${encodeURIComponent(lookupId)}?api_key=${encodeURIComponent(apiKey)}`;
      const res = await fetchWithResilience<FanartResponse>(this.id, url);
      const logoUrl = pickBestArtwork(res.hdmovielogo || res.hdtvlogo || res.clearlogo);
      const bannerUrl = pickBestArtwork(res.moviebanner || res.tvbanner);
      const backdropUrl = pickBestArtwork(res.moviebackground || res.showbackground);
      if (!logoUrl && !bannerUrl && !backdropUrl) return null;
      return { logoUrl, bannerUrl, backdropUrl };
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
