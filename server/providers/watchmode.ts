import type {
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

interface WatchmodeSearchResult {
  title_results?: {
    id: number;
    name: string;
    type?: string;
    year?: number;
    imdb_id?: string;
    tmdb_id?: number;
  }[];
}

interface WatchmodeSourceItem {
  source_id: number;
  name: string;
  type: 'sub' | 'buy' | 'rent' | 'free' | 'tve' | string;
  region: string;
  web_url?: string;
  format?: string;
}

export interface ExternalAvailabilityOffer {
  name: string;
  type: 'flatrate' | 'rent' | 'buy' | 'free';
  url?: string;
  provider: 'Watchmode' | 'Streaming Availability';
}

const ALLOWED_FREE_REGIONS = new Set(['BR', 'US', 'PT']); // Free plan: max 3 countries
const MAX_CACHE_TTL = SOURCE_TTL_SECONDS.watchmode; // 30 days max

export class WatchmodeProvider implements MediaProvider {
  public readonly id = 'watchmode';
  private manifest: ProviderManifest = {
    id: 'watchmode',
    name: 'Watchmode (Disponibilidade BR)',
    description: 'Consulta sob demanda (apenas ao abrir um título) de onde assistir oficialmente no Brasil. Plano gratuito não comercial: máx. 3 países, atribuição obrigatória e cache de até 30 dias.',
    version: '1.0.0',
    officialUrl: 'https://www.watchmode.com',
    docsUrl: 'https://api.watchmode.com/docs/',
    categories: ['availability'],
    capabilities: ['availability'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.WATCHMODE_API_KEY),
    rateLimitPerMinute: 30,
    countries: ['BR', 'US', 'PT'],
    languages: ['pt-BR', 'en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Watchmode Free Non-Commercial Tier (Atribuição obrigatória, máx. 3 países, cache <= 30 dias)',
    attributionRequired: 'Dados de disponibilidade de streaming fornecidos por Watchmode.com.',
    priority: 82,
    enabled: true,
    cacheTtlSeconds: MAX_CACHE_TTL,
    syncIntervalHours: 720,
  };

  private getApiKey(): string {
    return (process.env.WATCHMODE_API_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'Watchmode ativo (consulta sob demanda apenas na página de detalhes).'
        : 'Watchmode em standby (defina WATCHMODE_API_KEY no servidor para ativar disponibilidade BR).',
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
    title?: string;
    region?: string;
  }): Promise<ExternalAvailabilityOffer[]> {
    const apiKey = this.getApiKey();
    if (!this.manifest.enabled || !apiKey) return [];

    const region = ALLOWED_FREE_REGIONS.has((params.region || 'BR').toUpperCase())
      ? (params.region || 'BR').toUpperCase()
      : 'BR';

    const lookupKey = params.imdbId || params.tmdbId || params.title?.toLowerCase().trim();
    if (!lookupKey) return [];

    const cacheKey = `watchmode:avail:${region}:${lookupKey}`;
    return globalCache.getOrSetSWR(cacheKey, Math.min(this.manifest.cacheTtlSeconds, MAX_CACHE_TTL), async () => {
      let watchmodeId: number | null = null;

      if (params.imdbId) {
        const search = await fetchWithResilience<WatchmodeSearchResult>(
          this.id,
          `https://api.watchmode.com/v1/search/?apiKey=${encodeURIComponent(apiKey)}&search_field=imdb_id&search_value=${encodeURIComponent(params.imdbId)}`,
        );
        watchmodeId = search.title_results?.[0]?.id ?? null;
      }

      if (!watchmodeId && params.tmdbId) {
        const search = await fetchWithResilience<WatchmodeSearchResult>(
          this.id,
          `https://api.watchmode.com/v1/search/?apiKey=${encodeURIComponent(apiKey)}&search_field=tmdb_id&search_value=${encodeURIComponent(params.tmdbId)}`,
        );
        watchmodeId = search.title_results?.[0]?.id ?? null;
      }

      if (!watchmodeId && params.title) {
        const search = await fetchWithResilience<WatchmodeSearchResult>(
          this.id,
          `https://api.watchmode.com/v1/search/?apiKey=${encodeURIComponent(apiKey)}&search_field=name&search_value=${encodeURIComponent(params.title)}`,
        );
        watchmodeId = search.title_results?.[0]?.id ?? null;
      }

      if (!watchmodeId) return [];

      const sources = await fetchWithResilience<WatchmodeSourceItem[]>(
        this.id,
        `https://api.watchmode.com/v1/title/${watchmodeId}/sources/?apiKey=${encodeURIComponent(apiKey)}&regions=${encodeURIComponent(region)}`,
      );

      const seen = new Set<string>();
      const offers: ExternalAvailabilityOffer[] = [];
      for (const s of sources || []) {
        if (!s.name) continue;
        const mappedType: ExternalAvailabilityOffer['type'] =
          s.type === 'free' ? 'free' : s.type === 'rent' ? 'rent' : s.type === 'buy' ? 'buy' : 'flatrate';
        const dedup = `${s.name.toLowerCase()}:${mappedType}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        offers.push({
          name: s.name,
          type: mappedType,
          url: s.web_url,
          provider: 'Watchmode',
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
