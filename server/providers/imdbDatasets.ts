import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import type {
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import { addProviderLog, getProviderMetrics, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaItem } from './normalizedAdapter.ts';

interface ImdbTitleRecord {
  tconst: string;
  titleType: 'movie' | 'tvSeries';
  primaryTitle: string;
  originalTitle: string;
  startYear?: number;
  runtimeMinutes?: number;
  genres: string[];
  averageRating: number;
  numVotes: number;
  episodeCount?: number;
}

interface ImdbDatasetCacheFile {
  updatedAt: string;
  source: string;
  titles: ImdbTitleRecord[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const IMDB_INDEX_FILE = path.join(DATA_DIR, 'imdb-datasets-index.json');
const IMDB_BASE = 'https://datasets.imdbws.com';

export class ImdbDatasetsProvider implements MediaProvider {
  public readonly id = 'imdb_datasets';
  private titles = new Map<string, ImdbTitleRecord>();
  private lastImportedAt: string | null = null;
  private importing = false;

  private manifest: ProviderManifest = {
    id: 'imdb_datasets',
    name: 'IMDb Datasets (Não Comercial)',
    description: 'Importação diária em streaming dos arquivos públicos .tsv.gz do IMDb (title.basics, title.ratings, title.episode) para enriquecimento de notas e catálogo de referência.',
    version: '1.0.0',
    officialUrl: 'https://datasets.imdbws.com/',
    docsUrl: 'https://developer.imdb.com/non-commercial-datasets/',
    categories: ['catalog', 'metadata'],
    capabilities: ['catalog', 'details', 'search'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 10,
    countries: ['GLOBAL'],
    languages: ['en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'IMDb Non-Commercial Datasets License (Uso Pessoal / Não Comercial)',
    attributionRequired: 'Informações de referência cortesia de IMDb (https://www.imdb.com) — Datasets não comerciais.',
    priority: 74,
    enabled: process.env.IMDB_DATASETS_ENABLED !== 'false',
    cacheTtlSeconds: SOURCE_TTL_SECONDS.imdb_datasets, // 24h
    syncIntervalHours: 24,
  };

  constructor() {
    this.loadIndexFromDisk();
  }

  private loadIndexFromDisk(): void {
    try {
      if (!fs.existsSync(IMDB_INDEX_FILE)) return;
      const raw = JSON.parse(fs.readFileSync(IMDB_INDEX_FILE, 'utf8')) as ImdbDatasetCacheFile;
      if (Array.isArray(raw.titles)) {
        for (const t of raw.titles) {
          if (t.genres.some((g) => /^(documentary|news|reality-tv|talk-show|game-show|sport)$/i.test(g))) continue;
          this.titles.set(t.tconst, t);
        }
        this.lastImportedAt = raw.updatedAt || null;
        const m = getProviderMetrics(this.id);
        m.catalogCount = this.titles.size;
        m.lastSyncAt = this.lastImportedAt;
      }
    } catch {
      // ignore corrupted index
    }
  }

  private saveIndexToDisk(): void {
    try {
      if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
      const payload: ImdbDatasetCacheFile = {
        updatedAt: new Date().toISOString(),
        source: IMDB_BASE,
        titles: Array.from(this.titles.values()),
      };
      const tmp = `${IMDB_INDEX_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, IMDB_INDEX_FILE);
      this.lastImportedAt = payload.updatedAt;
    } catch {
      // non-fatal
    }
  }

  async initialize(): Promise<void> {
    addProviderLog(
      this.id,
      'info',
      this.titles.size > 0
        ? `IMDb Datasets carregado do disco (${this.titles.size} títulos indexados).`
        : 'IMDb Datasets pronto para importação diária via job (.tsv.gz).',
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

  private async streamGzipTsv(
    filename: string,
    onLine: (cols: string[], lineNo: number) => boolean | void,
    timeoutMs = 35000,
  ): Promise<number> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let processed = 0;
    try {
      const res = await fetch(`${IMDB_BASE}/${filename}`, {
        signal: controller.signal,
        headers: { 'User-Agent': 'LuminaPlay/2.0 (Non-Commercial IMDb Datasets Importer)' },
      });
      if (!res.ok || !res.body) {
        throw new Error(`HTTP ${res.status} ao baixar ${filename}`);
      }
      const nodeStream = Readable.fromWeb(res.body as unknown as import('node:stream/web').ReadableStream);
      const gunzip = zlib.createGunzip();
      const rl = readline.createInterface({ input: nodeStream.pipe(gunzip), crlfDelay: Infinity });

      let lineNo = 0;
      for await (const line of rl) {
        lineNo++;
        if (lineNo === 1) continue; // header
        processed++;
        const shouldStop = onLine(line.split('\t'), lineNo);
        if (shouldStop === true) {
          rl.close();
          gunzip.destroy();
          nodeStream.destroy();
          break;
        }
      }
      return processed;
    } catch (err: unknown) {
      if (processed > 0 && err instanceof Error && (err.name === 'AbortError' || err.message.includes('premature'))) {
        return processed;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Daily job: streams title.ratings.tsv.gz -> title.basics.tsv.gz -> title.episode.tsv.gz
   * Keeps top high-vote non-adult movies & series bounded cleanly in memory/disk.
   */
  async runDailyImport(maxTitles = 600): Promise<{ imported: number; ratingsScanned: number; episodesCounted: number }> {
    if (!this.manifest.enabled || this.importing) {
      return { imported: this.titles.size, ratingsScanned: 0, episodesCounted: 0 };
    }
    this.importing = true;
    const start = Date.now();
    const metrics = getProviderMetrics(this.id);
    metrics.totalRequests++;

    try {
      // 1) Stream title.ratings.tsv.gz and keep high-vote titles (>= 25k votes)
      const ratingsMap = new Map<string, { rating: number; votes: number }>();
      const ratingsScanned = await this.streamGzipTsv(
        'title.ratings.tsv.gz',
        (cols) => {
          const tconst = cols[0];
          const rating = parseFloat(cols[1]);
          const votes = parseInt(cols[2], 10);
          if (tconst && votes >= 25_000 && Number.isFinite(rating)) {
            ratingsMap.set(tconst, { rating, votes });
          }
        },
        25000,
      );

      // Keep top-voted candidate set
      const topIds = new Set(
        Array.from(ratingsMap.entries())
          .sort((a, b) => b[1].votes - a[1].votes)
          .slice(0, maxTitles * 3)
          .map(([id]) => id),
      );

      // 2) Stream title.basics.tsv.gz to match movies & tvSeries
      const matched = new Map<string, ImdbTitleRecord>();
      await this.streamGzipTsv(
        'title.basics.tsv.gz',
        (cols) => {
          const tconst = cols[0];
          if (!topIds.has(tconst)) return;
          const titleType = cols[1];
          const isAdult = cols[4] === '1';
          if (isAdult || (titleType !== 'movie' && titleType !== 'tvSeries')) return;
          const ratingInfo = ratingsMap.get(tconst);
          if (!ratingInfo) return;
          const startYear = cols[5] && cols[5] !== '\\N' ? parseInt(cols[5], 10) : undefined;
          const runtime = cols[7] && cols[7] !== '\\N' ? parseInt(cols[7], 10) : undefined;
          const genres = cols[8] && cols[8] !== '\\N' ? cols[8].split(',').filter(Boolean) : [];
          if (genres.some((g) => /^(documentary|news|reality-tv|talk-show|game-show|sport)$/i.test(g))) return;
          matched.set(tconst, {
            tconst,
            titleType,
            primaryTitle: sanitizeText(cols[2], 160),
            originalTitle: sanitizeText(cols[3] || cols[2], 160),
            startYear: startYear && startYear >= 1900 ? startYear : undefined,
            runtimeMinutes: runtime && runtime > 0 ? runtime : undefined,
            genres,
            averageRating: ratingInfo.rating,
            numVotes: ratingInfo.votes,
          });
          if (matched.size >= maxTitles) return true;
        },
        30000,
      );

      // 3) Stream title.episode.tsv.gz (bounded scan) to count episodes for matched tvSeries
      const seriesIds = new Set(Array.from(matched.values()).filter((m) => m.titleType === 'tvSeries').map((m) => m.tconst));
      let episodesCounted = 0;
      if (seriesIds.size > 0) {
        await this.streamGzipTsv(
          'title.episode.tsv.gz',
          (cols, lineNo) => {
            const parentTconst = cols[1];
            if (parentTconst && seriesIds.has(parentTconst)) {
              const rec = matched.get(parentTconst);
              if (rec) {
                rec.episodeCount = (rec.episodeCount || 0) + 1;
                episodesCounted++;
              }
            }
            if (lineNo > 450_000) return true; // keep daily job fast & memory safe
          },
          18000,
        ).catch(() => 0);
      }

      if (matched.size > 0) {
        this.titles = matched;
        this.saveIndexToDisk();
      }

      metrics.totalResponseMs += Date.now() - start;
      metrics.consecutiveFailures = 0;
      metrics.lastSyncAt = new Date().toISOString();
      metrics.lastError = null;
      metrics.catalogCount = this.titles.size;
      addProviderLog(this.id, 'info', `Job IMDb Datasets concluído: ${this.titles.size} títulos indexados, ${episodesCounted} episódios contabilizados.`);
      return { imported: this.titles.size, ratingsScanned, episodesCounted };
    } catch (err: unknown) {
      metrics.failedRequests++;
      metrics.consecutiveFailures++;
      metrics.lastError = err instanceof Error ? err.message : 'Erro ao importar IMDb Datasets';
      addProviderLog(this.id, 'error', `Erro IMDb Datasets: ${metrics.lastError}`);
      return { imported: this.titles.size, ratingsScanned: 0, episodesCounted: 0 };
    } finally {
      this.importing = false;
    }
  }

  getByImdbId(imdbId: string): ImdbTitleRecord | null {
    return this.titles.get(imdbId) || null;
  }

  getNormalizedTop(limit = 30): NormalizedTitle[] {
    const sorted = Array.from(this.titles.values())
      .sort((a, b) => b.numVotes - a.numVotes)
      .slice(0, limit);
    const updatedAt = this.lastImportedAt || new Date().toISOString();
    return sorted.map((r) => ({
      id: `imdbds:${r.tconst}`,
      source: this.id,
      type: r.titleType === 'tvSeries' ? 'series' : 'movie',
      title: r.primaryTitle,
      originalTitle: r.originalTitle,
      year: r.startYear,
      overview: `Referência IMDb Datasets (${r.numVotes.toLocaleString('pt-BR')} votos${r.episodeCount ? `, ${r.episodeCount} episódios catalogados` : ''}).`,
      rating: Number(r.averageRating.toFixed(1)),
      genres: r.genres.slice(0, 4),
      externalIds: { imdb: r.tconst },
      streams: [],
      updatedAt,
    }));
  }

  async getCatalog(_category = 'top', limit = 30): Promise<MediaItem[]> {
    return this.getNormalizedTop(limit).map((n) =>
      normalizedToMediaItem(n, {
        providerName: 'IMDb Datasets',
        sourceUrl: n.externalIds.imdb ? `https://www.imdb.com/title/${n.externalIds.imdb}/` : undefined,
        isFree: false,
      }),
    );
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    const start = Date.now();
    const metrics = getProviderMetrics(this.id);
    try {
      metrics.totalRequests++;
      const res = await fetch(`${IMDB_BASE}/title.ratings.tsv.gz`, { method: 'HEAD' });
      metrics.totalResponseMs += Date.now() - start;
      if (res.ok) {
        metrics.consecutiveFailures = 0;
        metrics.lastError = null;
        metrics.lastSyncAt = this.lastImportedAt || new Date().toISOString();
      } else {
        metrics.failedRequests++;
        metrics.lastError = `HTTP ${res.status}`;
      }
    } catch (err: unknown) {
      metrics.failedRequests++;
      metrics.lastError = err instanceof Error ? err.message : 'Erro de conexão';
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
