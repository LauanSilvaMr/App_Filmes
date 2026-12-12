import type {
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  WatchProviderOffer,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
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
  type: 'sub' | 'buy' | 'rent' | 'free' | 'tve' | 'ads' | string;
  region: string;
  web_url?: string;
  format?: string;
}

interface WatchmodeReleaseItem {
  id: number;
  title: string;
  type?: string;
  imdb_id?: string;
  tmdb_id?: number;
  source_id?: number;
  source_name?: string;
  source_release_date?: string;
  poster_url?: string;
  is_original?: number;
}

export interface ExternalAvailabilityOffer {
  name: string;
  logo?: string;
  type: 'flatrate' | 'rent' | 'buy' | 'free' | 'ads';
  url?: string;
  provider: 'Watchmode' | 'Streaming Availability';
}

const ALLOWED_FREE_REGIONS = new Set(['BR', 'US', 'PT']); // Free plan: max 3 countries
const MAX_CACHE_TTL = SOURCE_TTL_SECONDS.watchmode; // 30 days max

export class WatchmodeProvider implements MediaProvider {
  public readonly id = 'watchmode';
  private manifest: ProviderManifest = {
    id: 'watchmode',
    name: 'Watchmode (Novidades & Disponibilidade BR)',
    description: 'Consulta sob demanda (ficha do título e jobs) de onde assistir no BR com deeplinks oficiais e novidades em /v1/releases. Plano grátis: atribuição obrigatória e cache até 30 dias.',
    version: '1.1.0',
    officialUrl: 'https://www.watchmode.com',
    docsUrl: 'https://api.watchmode.com/docs/',
    categories: ['availability', 'catalog'],
    capabilities: ['availability', 'trending'],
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
    syncIntervalHours: 12,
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
        ? 'Watchmode ativo (novidades /v1/releases nos jobs + deeplinks BR sob demanda na ficha).'
        : 'Watchmode em standby (defina WATCHMODE_API_KEY no servidor para ativar).',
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
   * Novidades que chegaram aos streamings (/v1/releases) — chamado no job / módulo Lançamentos.
   */
  async getRecentStreamingReleases(limit = 18): Promise<MediaItem[]> {
    const apiKey = this.getApiKey();
    if (!this.manifest.enabled || !apiKey) return [];
    const cacheKey = `watchmode:releases:br:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.releases, async () => {
      const data = await fetchWithResilience<{ releases?: WatchmodeReleaseItem[] }>(
        this.id,
        `https://api.watchmode.com/v1/releases/?apiKey=${encodeURIComponent(apiKey)}&regions=BR&limit=${Math.min(40, limit)}`,
      );
      const seen = new Set<string>();
      const out: MediaItem[] = [];
      for (const r of data.releases || []) {
        if (!r.title) continue;
        const key = r.imdb_id || String(r.tmdb_id || r.id);
        if (seen.has(key)) continue;
        seen.add(key);
        const mediaType: MediaItem['mediaType'] = r.type === 'tv_series' || r.type === 'tv_miniseries' ? 'series' : 'movie';
        const wp: WatchProviderOffer[] = r.source_name
          ? [{ name: r.source_name, type: 'flatrate', region: 'BR', source: 'Watchmode' }]
          : [];
        out.push({
          id: r.tmdb_id
            ? `tmdb:${mediaType === 'series' ? 'tv' : 'movie'}:${r.tmdb_id}`
            : r.imdb_id
              ? `cinemeta:${mediaType}:${r.imdb_id}`
              : `watchmode:${r.id}`,
          providerId: this.id,
          providerName: 'Watchmode',
          mediaType,
          contentKind: 'feature',
          title: sanitizeText(r.title, 150),
          originalTitle: sanitizeText(r.title, 150),
          synopsis: r.source_name
            ? `Chegou recentemente em ${r.source_name} (Brasil).`
            : 'Novidade recém-chegada ao streaming no Brasil (Watchmode).',
          year: r.source_release_date ? parseInt(r.source_release_date.slice(0, 4), 10) : undefined,
          releaseDate: r.source_release_date,
          releaseDates: r.source_release_date ? { streamingBR: r.source_release_date } : undefined,
          releaseType: 'digital',
          territory: 'BR',
          posterUrl: r.poster_url,
          backdropUrl: r.poster_url,
          genres: [r.source_name || 'Streaming'],
          languages: ['pt-BR'],
          hasAds: false,
          isFree: false,
          isPlayable: false,
          availability: 'external_platform',
          watchProviders: wp.length > 0 ? wp : undefined,
          externalIds: {
            imdbId: r.imdb_id || undefined,
            tmdbId: r.tmdb_id ? String(r.tmdb_id) : undefined,
          },
          provenance: ['Watchmode'],
        });
        if (out.length >= limit) break;
      }
      return out;
    });
  }

  /**
   * Called ONLY when opening a title's detail page or inside the daily alert job (never on catalog grid).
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
          s.type === 'free'
            ? 'free'
            : s.type === 'ads'
              ? 'ads'
              : s.type === 'rent'
                ? 'rent'
                : s.type === 'buy'
                  ? 'buy'
                  : 'flatrate';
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
