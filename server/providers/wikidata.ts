import type {
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaItem } from './normalizedAdapter.ts';

interface SparqlBinding {
  [key: string]: { type: string; value: string } | undefined;
}

interface SparqlResponse {
  results?: { bindings?: SparqlBinding[] };
}

export interface WikidataEnrichment {
  wikidataId: string;
  imdbId?: string;
  tmdbId?: string;
  tvmazeId?: string;
  awards: string[];
  publicDomain: boolean;
}

const SPARQL_ENDPOINT = 'https://query.wikidata.org/sparql';
const WIKIDATA_HEADERS = {
  Accept: 'application/sparql-results+json',
  'User-Agent': 'LuminaPlay/2.0 (Open Audiovisual Platform; +https://luminaplay.app)',
};

export class WikidataProvider implements MediaProvider {
  public readonly id = 'wikidata';
  private manifest: ProviderManifest = {
    id: 'wikidata',
    name: 'Wikidata SPARQL',
    description: 'Cruzamento aberto de identificadores externos (IMDb, TMDB, TVMaze), premiações e descoberta de obras verificadas em domínio público via SPARQL.',
    version: '1.0.0',
    officialUrl: 'https://www.wikidata.org',
    docsUrl: 'https://www.wikidata.org/wiki/Wikidata:SPARQL_query_service',
    categories: ['metadata', 'catalog'],
    capabilities: ['catalog', 'details'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 20,
    countries: ['GLOBAL', 'BR'],
    languages: ['pt', 'en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'CC0 1.0 Domínio Público (Wikidata)',
    attributionRequired: 'Dados estruturados de cruzamento de IDs e prêmios via Wikidata (CC0)',
    priority: 75,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.wikidata, // 12h
    syncIntervalHours: 24,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Wikidata SPARQL inicializado.');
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

  private async runSparql(query: string): Promise<SparqlBinding[]> {
    const url = `${SPARQL_ENDPOINT}?format=json&query=${encodeURIComponent(query)}`;
    const data = await fetchWithResilience<SparqlResponse>(this.id, url, { headers: WIKIDATA_HEADERS }, 14000, 1);
    return data.results?.bindings || [];
  }

  /**
   * Cross-references external IDs (IMDb / TMDB / TVMaze), awards, and public-domain copyright status (Q19652)
   */
  async enrichByExternalIds(ids: { imdbId?: string; tmdbId?: string; tvmazeId?: string }): Promise<WikidataEnrichment | null> {
    if (!this.manifest.enabled) return null;
    const cleanImdb = ids.imdbId && /^tt\d{5,10}$/.test(ids.imdbId) ? ids.imdbId : undefined;
    const cleanTmdb = ids.tmdbId && /^\d{1,10}$/.test(ids.tmdbId) ? ids.tmdbId : undefined;
    const cleanTvmaze = ids.tvmazeId && /^\d{1,10}$/.test(ids.tvmazeId) ? ids.tvmazeId : undefined;
    if (!cleanImdb && !cleanTmdb && !cleanTvmaze) return null;

    const cacheKey = `wd:enrich:${cleanImdb || ''}:${cleanTmdb || ''}:${cleanTvmaze || ''}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const matchClause = cleanImdb
        ? `?item wdt:P345 "${cleanImdb}" .`
        : cleanTmdb
          ? `{ ?item wdt:P4947 "${cleanTmdb}" . } UNION { ?item wdt:P4983 "${cleanTmdb}" . }`
          : `?item wdt:P8600 "${cleanTvmaze}" .`;

      const sparql = `
        SELECT ?item ?imdb ?tmdbMovie ?tmdbTv ?tvmaze ?copyright (GROUP_CONCAT(DISTINCT ?awardLabel; separator=" | ") AS ?awards) WHERE {
          ${matchClause}
          OPTIONAL { ?item wdt:P345 ?imdb . }
          OPTIONAL { ?item wdt:P4947 ?tmdbMovie . }
          OPTIONAL { ?item wdt:P4983 ?tmdbTv . }
          OPTIONAL { ?item wdt:P8600 ?tvmaze . }
          OPTIONAL { ?item wdt:P6216 ?copyright . }
          OPTIONAL {
            ?item wdt:P166 ?award .
            ?award rdfs:label ?awardLabel .
            FILTER(LANG(?awardLabel) IN ("pt", "en"))
          }
        }
        GROUP BY ?item ?imdb ?tmdbMovie ?tmdbTv ?tvmaze ?copyright
        LIMIT 1
      `;

      const rows = await this.runSparql(sparql);
      const row = rows[0];
      if (!row?.item?.value) return null;
      const wikidataId = row.item.value.split('/').pop() || '';
      const awards = (row.awards?.value || '')
        .split(' | ')
        .map((a) => a.trim())
        .filter(Boolean)
        .slice(0, 6);
      const publicDomain = Boolean(row.copyright?.value?.endsWith('/Q19652'));

      return {
        wikidataId,
        imdbId: row.imdb?.value || cleanImdb,
        tmdbId: row.tmdbMovie?.value || row.tmdbTv?.value || cleanTmdb,
        tvmazeId: row.tvmaze?.value || cleanTvmaze,
        awards,
        publicDomain,
      };
    });
  }

  /**
   * Discovers verified Public Domain films with IMDb IDs and Internet Archive identifiers via Wikidata
   */
  async getPublicDomainNormalized(limit = 16): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled) return [];
    const safeLimit = Math.max(4, Math.min(30, limit));
    const cacheKey = `wd:pd:${safeLimit}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const sparql = `
        SELECT ?item ?itemLabel ?year ?imdb ?tmdb ?ia WHERE {
          {
            SELECT ?item ?imdb ?ia WHERE {
              ?item wdt:P31 wd:Q11424 ;
                    wdt:P6216 wd:Q19652 ;
                    wdt:P724 ?ia ;
                    wdt:P345 ?imdb .
            }
            LIMIT ${safeLimit}
          }
          OPTIONAL { ?item wdt:P577 ?pubDate . BIND(YEAR(?pubDate) AS ?year) }
          OPTIONAL { ?item wdt:P4947 ?tmdb . }
          SERVICE wikibase:label { bd:serviceParam wikibase:language "pt,en". }
        }
        LIMIT ${safeLimit}
      `;
      const rows = await this.runSparql(sparql);
      const seen = new Set<string>();
      const out: NormalizedTitle[] = [];
      for (const r of rows) {
        const qid = r.item?.value?.split('/').pop();
        const title = r.itemLabel?.value;
        if (!qid || !title || /^Q\d+$/.test(title) || seen.has(qid)) continue;
        seen.add(qid);
        const yearNum = r.year?.value ? parseInt(r.year.value, 10) : undefined;
        out.push({
          id: `wd:${qid}`,
          source: this.id,
          type: 'movie',
          title: sanitizeText(title, 150),
          originalTitle: sanitizeText(title, 150),
          year: yearNum && yearNum >= 1890 && yearNum <= 2030 ? yearNum : undefined,
          overview: `Obra verificada em Domínio Público na Wikidata (${qid})${r.ia?.value ? ` com acervo no Internet Archive (${r.ia.value}).` : '.'}`,
          poster: r.ia?.value ? `https://archive.org/services/img/${encodeURIComponent(r.ia.value)}` : undefined,
          genres: ['Domínio Público', 'Clássico'],
          externalIds: {
            wikidata: qid,
            imdb: r.imdb?.value,
            tmdb: r.tmdb?.value,
          },
          streams: [],
          updatedAt: new Date().toISOString(),
        });
      }
      getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, out.length);
      return out;
    });
  }

  async getCatalog(_category = 'public_domain', limit = 16): Promise<MediaItem[]> {
    const list = await this.getPublicDomainNormalized(limit);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Wikidata',
        sourceUrl: `https://www.wikidata.org/wiki/${n.externalIds.wikidata}`,
        isFree: true,
        hasAds: false,
        releaseType: 'archive',
        publicDomainVerified: true,
      }),
    );
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await this.runSparql('SELECT ?item WHERE { VALUES ?item { wd:Q11424 } } LIMIT 1');
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
