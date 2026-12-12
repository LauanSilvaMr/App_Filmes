import type {
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

interface WikiSummaryResponse {
  title?: string;
  extract?: string;
  description?: string;
  content_urls?: { desktop?: { page?: string } };
  thumbnail?: { source?: string };
  type?: string;
}

interface WikiSearchResponse {
  pages?: { key?: string; title?: string; description?: string }[];
}

export interface PortugueseSummary {
  title: string;
  extract: string;
  pageUrl?: string;
}

export class WikipediaPtProvider implements MediaProvider {
  public readonly id = 'wikipedia_pt';
  private manifest: ProviderManifest = {
    id: 'wikipedia_pt',
    name: 'Wikipedia REST (pt-BR)',
    description: 'Enriquece sinopses de filmes, séries e animes com resumo em português diretamente da API REST oficial da Wikipédia (pt.wikipedia.org, cache 24h).',
    version: '1.0.0',
    officialUrl: 'https://pt.wikipedia.org',
    docsUrl: 'https://pt.wikipedia.org/api/rest_v1/',
    categories: ['metadata'],
    capabilities: ['details'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['BR', 'PT'],
    languages: ['pt-BR', 'pt'],
    mediaTypes: ['movie', 'series', 'anime'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'CC BY-SA 4.0 (Wikipédia em Português)',
    attributionRequired: 'Resumos em português via Wikipédia (pt.wikipedia.org, CC BY-SA 4.0)',
    priority: 75,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.wikipedia_pt,
    syncIntervalHours: 24,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Wikipedia REST pt inicializada para enriquecimento de sinopses em português.');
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

  async getSummaryPt(title: string, mediaType?: string): Promise<PortugueseSummary | null> {
    if (!this.manifest.enabled || !title.trim()) return null;
    const cleanTitle = title.trim();
    const cacheKey = `wiki_pt:${cleanTitle.toLowerCase()}:${mediaType || ''}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const headers = {
        Accept: 'application/json',
        'User-Agent': 'LuminaPlay/2.0 (cinema metadata enrichment)',
      };

      // 1) Busca página mais relevante em pt.wikipedia.org (filme/série/anime)
      const hint = mediaType === 'series' ? 'série' : mediaType === 'anime' ? 'anime' : 'filme';
      const searchRes = await fetchWithResilience<WikiSearchResponse>(
        this.id,
        `https://pt.wikipedia.org/w/rest.php/v1/search/title?q=${encodeURIComponent(`${cleanTitle} ${hint}`)}&limit=3`,
        { headers },
        8000,
        1,
      ).catch(() => ({ pages: [] }));

      const candidateKey =
        searchRes.pages?.find((p) => /filme|s[ée]rie|anime|anima[çc][ãa]o|cinema/i.test(p.description || ''))?.key ||
        searchRes.pages?.[0]?.key ||
        cleanTitle.replace(/\s+/g, '_');

      if (!candidateKey) return null;

      try {
        const sum = await fetchWithResilience<WikiSummaryResponse>(
          this.id,
          `https://pt.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(candidateKey)}`,
          { headers },
          8000,
          1,
        );
        if (!sum.extract || sum.type === 'disambiguation' || sum.extract.length < 40) {
          return null;
        }
        getProviderMetrics(this.id).catalogCount += 1;
        return {
          title: sanitizeText(sum.title || cleanTitle, 140),
          extract: sanitizeText(sum.extract, 650),
          pageUrl: sum.content_urls?.desktop?.page,
        };
      } catch {
        return null;
      }
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await this.getSummaryPt('Cidade de Deus', 'movie');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
