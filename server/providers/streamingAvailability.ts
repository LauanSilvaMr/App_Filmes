import type {
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import type { ExternalAvailabilityOffer } from './watchmode.ts';

interface StreamingAvailabilityOption {
  service?: { id?: string; name?: string };
  type?: 'subscription' | 'free' | 'rent' | 'buy' | 'addon' | string;
  link?: string;
}

interface StreamingAvailabilityShowResponse {
  streamingOptions?: Record<string, StreamingAvailabilityOption[]>;
}

export class StreamingAvailabilityProvider implements MediaProvider {
  public readonly id = 'streaming_availability';
  private manifest: ProviderManifest = {
    id: 'streaming_availability',
    name: 'Streaming Availability (Movie of the Night)',
    description: 'Alternativa sob demanda ao Watchmode para consultar disponibilidade oficial no Brasil por IMDb/TMDB ID (ativa com STREAMING_AVAILABILITY_KEY).',
    version: '4.0.0',
    officialUrl: 'https://www.movieofthenight.com/about/api',
    docsUrl: 'https://docs.movieofthenight.com/',
    categories: ['availability'],
    capabilities: ['availability'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.STREAMING_AVAILABILITY_KEY),
    rateLimitPerMinute: 30,
    countries: ['BR'],
    languages: ['pt-BR', 'en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Streaming Availability API (Movie of the Night / RapidAPI)',
    attributionRequired: 'Disponibilidade complementar fornecida por Streaming Availability API (Movie of the Night)',
    priority: 80,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.streaming_availability, // 12h
    syncIntervalHours: 24,
  };

  private getApiKey(): string {
    return (process.env.STREAMING_AVAILABILITY_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'Streaming Availability ativo (consulta sob demanda apenas nos detalhes).'
        : 'Streaming Availability em standby (defina STREAMING_AVAILABILITY_KEY no servidor para ativar).',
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

  /**
   * Called ONLY when opening a title's detail page (never on catalog grid).
   */
  async getAvailabilityForTitle(params: {
    imdbId?: string;
    tmdbId?: string;
    mediaType?: 'movie' | 'series';
    country?: string;
  }): Promise<ExternalAvailabilityOffer[]> {
    const apiKey = this.getApiKey();
    if (!this.manifest.enabled || !apiKey) return [];

    const country = (params.country || 'br').toLowerCase();
    const lookupId = params.imdbId
      ? params.imdbId
      : params.tmdbId
        ? `${params.mediaType === 'series' ? 'tv' : 'movie'}/${params.tmdbId}`
        : null;
    if (!lookupId) return [];

    const cacheKey = `streamavail:${country}:${lookupId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://streaming-availability.p.rapidapi.com/shows/${encodeURIComponent(lookupId)}?country=${encodeURIComponent(country)}`;
      const data = await fetchWithResilience<StreamingAvailabilityShowResponse>(this.id, url, {
        headers: {
          'X-RapidAPI-Key': apiKey,
          'X-RapidAPI-Host': 'streaming-availability.p.rapidapi.com',
        },
      });

      const list = data.streamingOptions?.[country] || [];
      const seen = new Set<string>();
      const offers: ExternalAvailabilityOffer[] = [];
      for (const opt of list) {
        const name = opt.service?.name;
        if (!name) continue;
        const mappedType: ExternalAvailabilityOffer['type'] =
          opt.type === 'free' ? 'free' : opt.type === 'rent' ? 'rent' : opt.type === 'buy' ? 'buy' : 'flatrate';
        const key = `${name.toLowerCase()}:${mappedType}`;
        if (seen.has(key)) continue;
        seen.add(key);
        offers.push({
          name,
          type: mappedType,
          url: opt.link,
          provider: 'Streaming Availability',
        });
      }
      return offers.slice(0, 12);
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
