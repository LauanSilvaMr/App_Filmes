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
import { normalizedStreamsToResolvedSources, normalizedToMediaDetails, normalizedToMediaItem } from './normalizedAdapter.ts';

interface EuropeanaSearchItem {
  id?: string;
  title?: string[];
  dcDescription?: string[];
  year?: string[];
  country?: string[];
  language?: string[];
  rights?: string[];
  dataProvider?: string[];
  edmPreview?: string[];
  edmIsShownBy?: string[];
  edmIsShownAt?: string[];
  dcCreator?: string[];
}

interface EuropeanaSearchResponse {
  items?: EuropeanaSearchItem[];
  totalResults?: number;
}

interface EuropeanaRecordResponse {
  object?: {
    about?: string;
    proxies?: {
      dcTitle?: Record<string, string[]>;
      dcDescription?: Record<string, string[]>;
      dcCreator?: Record<string, string[]>;
      year?: Record<string, string[]>;
    }[];
    aggregations?: {
      edmIsShownBy?: string;
      edmIsShownAt?: string;
      edmObject?: string;
      edmRights?: { def?: string[] };
      edmDataProvider?: Record<string, string[]>;
      webResources?: { about?: string; ebucoreHasMimeType?: string }[];
    }[];
  };
}

function firstText(map?: Record<string, string[]>): string | undefined {
  if (!map) return undefined;
  for (const key of ['pt', 'en', 'def', ...Object.keys(map)]) {
    const arr = map[key];
    if (Array.isArray(arr) && arr[0]) return arr[0];
  }
  return undefined;
}

export class EuropeanaProvider implements MediaProvider {
  public readonly id = 'europeana';
  private manifest: ProviderManifest = {
    id: 'europeana',
    name: 'Europeana (Cinema Europeu Aberto)',
    description: 'Acervo aberto de filmes de ficção europeus longos (TYPE:VIDEO, reusability=open, VIDEO_DURATION:long). Em standby até definir EUROPEANA_API_KEY no servidor.',
    version: '1.0.0',
    officialUrl: 'https://www.europeana.eu',
    docsUrl: 'https://pro.europeana.eu/page/search',
    categories: ['catalog', 'metadata', 'streaming'],
    capabilities: ['search', 'catalog', 'details', 'streams', 'validateStream'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.EUROPEANA_API_KEY),
    rateLimitPerMinute: 30,
    countries: ['EU', 'GLOBAL'],
    languages: ['en', 'fr', 'de', 'it', 'es', 'pt'],
    mediaTypes: ['movie'],
    supportsDownload: true,
    supportsDirectPlay: true,
    supportsEmbed: false,
    hasAds: false,
    license: 'Domínio Público / Reuso Aberto Europeana (reusability=open)',
    attributionRequired: 'Acervo audiovisual europeu via Europeana (europeana.eu)',
    priority: 87,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.europeana,
    syncIntervalHours: 24,
  };

  private getApiKey(): string {
    return (process.env.EUROPEANA_API_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'Europeana ativo (header X-Api-Key, filtros TYPE:VIDEO + reusability=open + VIDEO_DURATION:long).'
        : 'Europeana em standby (defina EUROPEANA_API_KEY no servidor para ativar).',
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

  private buildLicense(eurId: string, rightsUrl?: string, provider?: string): LicenseInfo {
    return {
      name: rightsUrl?.includes('publicdomain') ? 'Domínio Público (Europeana)' : 'Reuso Aberto (Europeana)',
      url: rightsUrl || 'https://www.europeana.eu/rights',
      attribution: `${provider || 'Europeana'} (europeana.eu)`,
      author: provider,
      sourceUrl: `https://www.europeana.eu/item${eurId.startsWith('/') ? eurId : `/${eurId}`}`,
      allowsDirectPlay: true,
      allowsDownload: true,
      hasAds: false,
      verified: true,
    };
  }

  private mapNormalized(item: EuropeanaSearchItem): NormalizedTitle | null {
    const rawId = item.id?.trim();
    const title = item.title?.[0]?.trim();
    if (!rawId || !title) return null;
    const textBlob = `${title} ${(item.dcDescription || []).join(' ')}`.toLowerCase();
    if (
      /\b(documentary|documentaries|document[aá]rio|non-?fiction|educational|educacional|reportage|reportagem|actuality|newsreel|jornal da tela|lecture|conference|speech|interview|commercial)\b/i.test(
        textBlob,
      )
    ) {
      return null;
    }

    const encodedId = rawId.replace(/^\//, '').replace(/\//g, '__');
    const yearMatch = (item.year?.[0] || '').match(/\b(18\d{2}|19\d{2}|20\d{2})\b/);
    const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
    const directCandidate = item.edmIsShownBy?.find((u) => /\.(mp4|webm|m3u8)(\?|$)/i.test(u));
    const streams: NormalizedTitleStream[] = directCandidate
      ? [
          {
            url: directCandidate.replace(/^http:\/\//i, 'https://'),
            format: directCandidate.includes('.m3u8') ? 'hls' : directCandidate.includes('.webm') ? 'webm' : 'mp4',
            quality: '720p',
            subtitles: [],
          },
        ]
      : [];

    return {
      id: `europeana:${encodedId}`,
      source: this.id,
      type: 'movie',
      title: sanitizeText(title, 160),
      originalTitle: sanitizeText(title, 160),
      year,
      overview: sanitizeText(item.dcDescription?.[0] || 'Longa-metragem em reuso aberto preservado no acervo da Europeana.', 650),
      poster: item.edmPreview?.[0]?.replace(/^http:\/\//i, 'https://'),
      backdrop: item.edmPreview?.[0]?.replace(/^http:\/\//i, 'https://'),
      genres: ['Cinema Europeu', 'Domínio Público'],
      externalIds: { europeana: rawId },
      streams,
      country: item.country?.[0],
      languages: (item.language || ['en']).slice(0, 3),
      updatedAt: new Date().toISOString(),
    };
  }

  async getNormalizedCatalog(query = 'film OR cinema', limit = 16, page = 1): Promise<NormalizedTitle[]> {
    const key = this.getApiKey();
    if (!this.manifest.enabled || !key) return [];
    const safePage = Math.max(1, Math.min(20, page));
    const start = (safePage - 1) * limit + 1;
    const cacheKey = `europeana:cat:${query.toLowerCase()}:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const qs = new URLSearchParams({
        query: query || 'film',
        rows: String(Math.min(36, Math.max(10, limit * 2))),
        start: String(start),
        reusability: 'open',
        media: 'true',
      });
      qs.append('qf', 'TYPE:VIDEO');
      qs.append('qf', 'VIDEO_DURATION:long');

      const data = await fetchWithResilience<EuropeanaSearchResponse>(
        this.id,
        `https://api.europeana.eu/record/v2/search.json?${qs.toString()}`,
        { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
      );

      const list = (data.items || [])
        .map((it) => this.mapNormalized(it))
        .filter((x): x is NormalizedTitle => x !== null)
        .slice(0, limit);

      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, list.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, list.filter((i) => i.streams.length > 0).length);
      return list;
    });
  }

  async getCatalog(_category = 'films', limit = 16, page = 1): Promise<MediaItem[]> {
    const list = await this.getNormalizedCatalog('film OR cinema', limit, page);
    return list.map((n) => {
      const lic = this.buildLicense(n.externalIds.europeana || n.id);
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
        isPlayable: n.streams.length > 0,
        availability: n.streams.length > 0 ? 'free_ad_free' : 'external_platform',
      };
    });
  }

  async search(query: string, limit = 12, page = 1): Promise<MediaItem[]> {
    if (!query.trim()) return [];
    const list = await this.getNormalizedCatalog(query.trim(), limit, page);
    return list.map((n) => {
      const lic = this.buildLicense(n.externalIds.europeana || n.id);
      return normalizedToMediaItem(n, {
        providerName: this.manifest.name,
        license: lic,
        sourceUrl: lic.sourceUrl,
        isFree: true,
        hasAds: false,
        releaseType: 'archive',
        publicDomainVerified: true,
      });
    });
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    const key = this.getApiKey();
    if (!this.manifest.enabled || !key || !nativeId) return null;
    const recordPath = `/${nativeId.replace(/__/g, '/').replace(/^\/+/, '')}`;
    const cacheKey = `europeana:detail:${recordPath}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const res = await fetchWithResilience<EuropeanaRecordResponse>(
        this.id,
        `https://api.europeana.eu/record/v2${recordPath}.json`,
        { headers: { 'X-Api-Key': key, Accept: 'application/json' } },
      );
      const obj = res.object;
      if (!obj) return null;
      const proxy = obj.proxies?.[0];
      const agg = obj.aggregations?.[0];
      const title = firstText(proxy?.dcTitle) || 'Filme Europeana';
      const overview = firstText(proxy?.dcDescription) || 'Filme em reuso aberto preservado na Europeana.';
      const creator = firstText(proxy?.dcCreator);
      const provider = firstText(agg?.edmDataProvider);
      const rightsUrl = agg?.edmRights?.def?.[0];
      const streams: NormalizedTitleStream[] = [];

      const candidates = [
        agg?.edmIsShownBy,
        ...(agg?.webResources || []).map((w) => w.about),
      ].filter((u): u is string => typeof u === 'string' && /^https?:\/\//i.test(u));

      const seen = new Set<string>();
      for (const rawUrl of candidates) {
        if (!/\.(mp4|webm|m3u8)(\?|$)/i.test(rawUrl)) continue;
        const clean = rawUrl.replace(/^http:\/\//i, 'https://');
        if (seen.has(clean)) continue;
        seen.add(clean);
        streams.push({
          url: clean,
          format: clean.includes('.m3u8') ? 'hls' : clean.includes('.webm') ? 'webm' : 'mp4',
          quality: '720p',
          subtitles: [],
        });
      }

      const norm: NormalizedTitle = {
        id: `europeana:${nativeId}`,
        source: this.id,
        type: 'movie',
        title: sanitizeText(title, 160),
        originalTitle: sanitizeText(title, 160),
        overview: sanitizeText(overview, 800),
        poster: agg?.edmObject?.replace(/^http:\/\//i, 'https://'),
        backdrop: agg?.edmObject?.replace(/^http:\/\//i, 'https://'),
        genres: ['Cinema Europeu', 'Domínio Público'],
        externalIds: { europeana: recordPath },
        streams,
        updatedAt: new Date().toISOString(),
      };

      const lic = this.buildLicense(recordPath, rightsUrl, provider);
      return normalizedToMediaDetails(norm, {
        providerName: this.manifest.name,
        license: lic,
        sourceUrl: agg?.edmIsShownAt || lic.sourceUrl,
        director: creator,
        isFree: true,
        hasAds: false,
        releaseType: 'archive',
        origin: 'public_domain',
        publicDomainVerified: true,
      });
    });
  }

  async getStreams(nativeId: string): Promise<ResolvedSource[]> {
    const d = await this.getDetails(nativeId);
    if (!d) return [];
    if (d.sources.length > 0) return d.sources;
    return normalizedStreamsToResolvedSources(
      {
        id: d.id,
        source: this.id,
        type: 'movie',
        title: d.title,
        originalTitle: d.originalTitle || d.title,
        overview: d.synopsis,
        genres: d.genres,
        externalIds: { europeana: d.externalIds.europeanaId },
        streams: [],
        updatedAt: new Date().toISOString(),
      },
      this.manifest.name,
      this.buildLicense(nativeId),
      'public_domain',
    );
  }

  async validateStream(url: string) {
    return defaultValidateStream(url);
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    if (!this.manifest.enabled || !this.manifest.keyConfigured) return buildProviderHealth(this.manifest);
    try {
      await this.getNormalizedCatalog('cinema', 2, 1);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
