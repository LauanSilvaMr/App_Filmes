import { z } from 'zod';
import type {
  AggregatedRatings,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

const MdbListResponseSchema = z.object({
  title: z.string().optional(),
  imdbid: z.string().nullable().optional(),
  tmdbid: z.number().nullable().optional(),
  traktid: z.number().nullable().optional(),
  ratings: z
    .array(
      z.object({
        source: z.string().optional(),
        value: z.number().nullable().optional(),
        score: z.number().nullable().optional(),
      }),
    )
    .optional(),
});

export interface MdbListEnrichment {
  ratings: AggregatedRatings;
  traktId?: string;
  imdbId?: string;
  tmdbId?: string;
}

const DAILY_REQUEST_LIMIT = 1000;

export class MdbListProvider implements MediaProvider {
  public readonly id = 'mdblist';
  private dailyCounterDate = new Date().toISOString().slice(0, 10);
  private dailyRequests = 0;

  private manifest: ProviderManifest = {
    id: 'mdblist',
    name: 'MDBList (Notas IMDb / RT / Metacritic / Letterboxd)',
    description:
      'Agrega notas oficiais de IMDb, Rotten Tomatoes, Metacritic e Letterboxd na página do título (standby sem MDBLIST_API_KEY, cache 7 dias, limite 1.000 req/dia).',
    version: '1.0.0',
    officialUrl: 'https://mdblist.com',
    docsUrl: 'https://mdblist.docs.apiary.io/',
    categories: ['metadata'],
    capabilities: ['details'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.MDBLIST_API_KEY),
    rateLimitPerMinute: 45,
    countries: ['GLOBAL'],
    languages: ['en', 'pt-BR'],
    mediaTypes: ['movie', 'series', 'anime'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'MDBList API',
    attributionRequired: 'Notas agregadas fornecidas via MDBList (mdblist.com)',
    priority: 81,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.mdblist, // 7 dias
    syncIntervalHours: 168,
  };

  private getApiKey(): string {
    return (process.env.MDBLIST_API_KEY || '').trim();
  }

  private consumeDailyQuota(): boolean {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== this.dailyCounterDate) {
      this.dailyCounterDate = today;
      this.dailyRequests = 0;
    }
    if (this.dailyRequests >= DAILY_REQUEST_LIMIT) {
      addProviderLog(this.id, 'warn', `Limite diário MDBList atingido (${DAILY_REQUEST_LIMIT} req/dia).`);
      return false;
    }
    this.dailyRequests++;
    return true;
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'MDBList ativo para agregação de notas IMDb/RT/Metacritic/Letterboxd (cache 7d, cap 1.000 req/dia).'
        : 'MDBList em standby (defina MDBLIST_API_KEY no servidor para ativar).',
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

  async getRatings(params: { imdbId?: string; tmdbId?: string; mediaType?: 'movie' | 'series' }): Promise<MdbListEnrichment | null> {
    const key = this.getApiKey();
    if (!this.manifest.enabled || !key) return null;
    const lookup = params.imdbId
      ? `i=${encodeURIComponent(params.imdbId)}`
      : params.tmdbId
        ? `tm=${encodeURIComponent(params.tmdbId)}&m=${params.mediaType === 'series' ? 'show' : 'movie'}`
        : null;
    if (!lookup) return null;

    const cacheKey = `mdblist:${lookup}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      if (!this.consumeDailyQuota()) return null;
      const raw = await fetchWithResilience<unknown>(
        this.id,
        `https://mdblist.com/api/?apikey=${encodeURIComponent(key)}&${lookup}`,
      );
      const parsed = MdbListResponseSchema.safeParse(raw);
      if (!parsed.success || !parsed.data.ratings || parsed.data.ratings.length === 0) return null;

      const data = parsed.data;
      const ratings: AggregatedRatings = {};
      for (const r of data.ratings || []) {
        const src = (r.source || '').toLowerCase();
        const val = typeof r.value === 'number' ? r.value : undefined;
        if (val == null || Number.isNaN(val) || val <= 0) continue;
        if (src === 'imdb') ratings.imdb = Number(val.toFixed(1));
        else if (src === 'tomatoes') ratings.rt = Math.round(val);
        else if (src === 'metacritic') ratings.metacritic = Math.round(val);
        else if (src === 'letterboxd') ratings.letterboxd = Number(val.toFixed(1));
      }

      if (!ratings.imdb && !ratings.rt && !ratings.metacritic && !ratings.letterboxd) {
        return null;
      }

      getProviderMetrics(this.id).catalogCount += 1;
      return {
        ratings,
        traktId: data.traktid ? String(data.traktid) : undefined,
        imdbId: data.imdbid || undefined,
        tmdbId: data.tmdbid ? String(data.tmdbid) : undefined,
      };
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    if (!this.manifest.enabled || !this.manifest.keyConfigured) return buildProviderHealth(this.manifest);
    try {
      await this.getRatings({ imdbId: 'tt0133093', mediaType: 'movie' });
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
