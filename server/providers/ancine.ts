import type {
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import {
  addProviderLog,
  fetchTextWithResilience,
  fetchWithResilience,
  getProviderMetrics,
  globalCache,
  SOURCE_TTL_SECONDS,
} from '../lib/cache.ts';
import { sanitizeText, validateExternalUrl } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaItem } from './normalizedAdapter.ts';

interface CkanResource {
  url?: string;
  format?: string;
  name?: string;
  last_modified?: string;
}

interface CkanPackage {
  id?: string;
  title?: string;
  notes?: string;
  resources?: CkanResource[];
}

interface CkanSearchResponse {
  result?: {
    results?: CkanPackage[];
  };
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function pickField(record: Record<string, string>, keys: string[]): string {
  const lowerMap = new Map<string, string>();
  for (const [k, v] of Object.entries(record)) {
    lowerMap.set(k.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''), v);
  }
  for (const k of keys) {
    const found = lowerMap.get(k);
    if (found && found.trim()) return found.trim();
  }
  return '';
}

export class AncineProvider implements MediaProvider {
  public readonly id = 'ancine';
  private manifest: ProviderManifest = {
    id: 'ancine',
    name: 'Ancine (Cinema Brasileiro)',
    description: 'Conector aberto configurável de lançamentos e obras cinematográficas brasileiras da Ancine (dados.gov.br) com suporte a JSON/CSV e descoberta CKAN.',
    version: '1.0.0',
    officialUrl: 'https://dados.gov.br/dados/organizacoes/visualizar/agencia-nacional-do-cinema-ancine',
    docsUrl: 'https://dados.gov.br',
    categories: ['catalog', 'metadata'],
    capabilities: ['catalog', 'search'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 20,
    countries: ['BR'],
    languages: ['pt-BR'],
    mediaTypes: ['movie'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Dados Abertos Governamentais (Ancine / dados.gov.br)',
    attributionRequired: 'Dados públicos de obras nacionais fornecidos pela Ancine (dados.gov.br)',
    priority: 83,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.ancine, // 24h
    syncIntervalHours: 24,
  };

  private getConfiguredDatasetUrl(): string {
    return (process.env.ANCINE_DATASET_URL || '').trim();
  }

  async initialize(): Promise<void> {
    const customUrl = this.getConfiguredDatasetUrl();
    addProviderLog(
      this.id,
      'info',
      customUrl
        ? `Ancine configurada com dataset customizado (${customUrl.slice(0, 60)}).`
        : 'Ancine inicializada com descoberta automática na API aberta dados.gov.br (ou defina ANCINE_DATASET_URL).',
    );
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

  private parseRecords(text: string, contentType: string): Record<string, string>[] {
    const trimmed = text.trim();
    if (!trimmed) return [];

    if (contentType.includes('json') || trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as unknown;
        const arr = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { records?: unknown[] }).records)
            ? (parsed as { records: unknown[] }).records
            : parsed && typeof parsed === 'object' && Array.isArray((parsed as { data?: unknown[] }).data)
              ? (parsed as { data: unknown[] }).data
              : [];
        return arr
          .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
          .slice(0, 300)
          .map((obj) => {
            const out: Record<string, string> = {};
            for (const [k, v] of Object.entries(obj)) {
              out[k] = v == null ? '' : String(v);
            }
            return out;
          });
      } catch {
        return [];
      }
    }

    // CSV / semicolon-delimited Brazilian government dataset
    const lines = trimmed.split(/\r?\n/).filter((l) => l.trim().length > 0);
    if (lines.length < 2) return [];
    const delimiter = (lines[0].match(/;/g)?.length || 0) >= (lines[0].match(/,/g)?.length || 0) ? ';' : ',';
    const headers = parseCsvLine(lines[0], delimiter);
    const out: Record<string, string>[] = [];
    for (let i = 1; i < Math.min(lines.length, 2501); i++) {
      const cols = parseCsvLine(lines[i], delimiter);
      const row: Record<string, string> = {};
      for (let c = 0; c < headers.length; c++) {
        row[headers[c]] = cols[c] || '';
      }
      out.push(row);
    }
    return out;
  }

  private async discoverDatasetUrlFromDadosGov(): Promise<string | null> {
    try {
      const data = await fetchWithResilience<CkanSearchResponse>(
        this.id,
        'https://dados.gov.br/api/3/action/package_search?q=ancine+lancamentos+comerciais&rows=6',
        {},
        10000,
        1,
      );
      const pkgs = data.result?.results || [];
      for (const pkg of pkgs) {
        const res = (pkg.resources || []).find(
          (r) =>
            r.url &&
            /^https?:\/\//i.test(r.url) &&
            /json|csv/i.test(r.format || r.url),
        );
        if (res?.url) return res.url;
      }
      return null;
    } catch {
      return null;
    }
  }

  async getBrazilianCinemaNormalized(limit = 24, customUrlOverride?: string): Promise<NormalizedTitle[]> {
    if (!this.manifest.enabled) return [];
    const targetUrl = (customUrlOverride || this.getConfiguredDatasetUrl()).trim();
    const cacheKey = `ancine:br:${targetUrl || 'auto'}:${limit}`;

    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      let resolvedUrl = targetUrl;
      if (!resolvedUrl) {
        const discovered = await this.discoverDatasetUrlFromDadosGov();
        if (discovered) resolvedUrl = discovered;
      }

      if (!resolvedUrl) {
        // Primary official Ancine Dados Abertos CSV (lancamentos comerciais por distribuidoras)
        resolvedUrl = 'https://dados.ancine.gov.br/dados-abertos/lancamentos-comerciais-por-distribuidoras.csv';
      }

      const check = validateExternalUrl(resolvedUrl);
      if (!check.valid) {
        throw new Error(check.error || 'URL do dataset Ancine bloqueada por segurança.');
      }

      const { text, contentType } = await fetchTextWithResilience(this.id, resolvedUrl, {}, 14000, 1);
      const rows = this.parseRecords(text, contentType);
      const seen = new Set<string>();
      const out: NormalizedTitle[] = [];

      for (let i = 0; i < rows.length && out.length < limit; i++) {
        const row = rows[i];
        const title = pickField(row, [
          'titulo_original',
          'titulo_brasil',
          'titulo',
          'nome_obra',
          'obra',
          'title',
        ]);
        if (!title) continue;
        const country = pickField(row, ['pais_obra', 'pais', 'nacionalidade', 'country']).toLowerCase();
        if (country && !country.includes('brasil') && !country.includes('brazil') && country !== 'br') {
          continue;
        }
        const cpb = pickField(row, ['cpb_roe', 'cpb', 'codigo', 'id']) || `${i + 1}`;
        const key = `${title.toLowerCase()}:${cpb}`;
        if (seen.has(key)) continue;
        seen.add(key);

        const dateRaw = pickField(row, ['data_lancamento_obra', 'data_lancamento', 'ano_lancamento', 'ano', 'year']);
        const yearMatch = dateRaw.match(/\b(19\d{2}|20\d{2})\b/);
        const year = yearMatch ? parseInt(yearMatch[1], 10) : undefined;
        const genre = pickField(row, ['genero', 'tipo_obra', 'categoria']) || 'Cinema Brasileiro';
        if (/\b(document[aá]rio|documentary|n[aã]o[\s-]?fic[cç][aã]o|jornal[ií]stico|reportagem|educacional)\b/i.test(genre)) {
          continue;
        }
        const distributor = pickField(row, ['razao_social_distribuidora', 'distribuidora', 'produtora', 'razao_social']);

        out.push({
          id: `ancine:${cpb.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
          source: this.id,
          type: 'movie',
          title: sanitizeText(title, 150),
          originalTitle: sanitizeText(title, 150),
          year,
          overview: sanitizeText(
            `Obra cinematográfica brasileira registrada na Ancine (CPB/ROE: ${cpb})${distributor ? ` · Distribuição/Produção: ${distributor}` : ''}.`,
            420,
          ),
          genres: ['Cinema Brasileiro', sanitizeText(genre, 40)].filter((v, idx, arr) => arr.indexOf(v) === idx),
          externalIds: { ancine: cpb },
          streams: [],
          country: 'BR',
          languages: ['pt-BR'],
          updatedAt: new Date().toISOString(),
        });
      }

      getProviderMetrics(this.id).catalogCount = Math.max(getProviderMetrics(this.id).catalogCount, out.length);
      return out;
    });
  }

  async getCatalog(_category = 'br', limit = 24): Promise<MediaItem[]> {
    const list = await this.getBrazilianCinemaNormalized(limit);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'Ancine (dados.gov.br)',
        sourceUrl: 'https://dados.gov.br/dados/organizacoes/visualizar/agencia-nacional-do-cinema-ancine',
        isFree: false,
        releaseType: 'theatrical',
        territory: 'BR',
      }),
    );
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await this.getBrazilianCinemaNormalized(4);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
