import fs from 'node:fs';
import path from 'node:path';
import type {
  ExternalIds,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
} from '../../src/shared/types.ts';
import {
  addProviderLog,
  fetchWithResilience,
  SOURCE_TTL_SECONDS,
} from '../lib/cache.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

interface AnimeCrossRefEntry {
  title: string;
  anilistId?: string;
  malId?: string;
  kitsuId?: string;
  anidbId?: string;
}

interface StoredAnimeOfflineIndex {
  updatedAt: string;
  totalEntries: number;
  entries: AnimeCrossRefEntry[];
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const INDEX_PATH = path.resolve(DATA_DIR, 'anime-offline-index.json');
const SOURCE_URL =
  'https://raw.githubusercontent.com/manami-project/anime-offline-database/master/anime-offline-database-minified.json';

function extractIdsFromSources(sources: unknown): Omit<AnimeCrossRefEntry, 'title'> {
  const out: Omit<AnimeCrossRefEntry, 'title'> = {};
  if (!Array.isArray(sources)) return out;
  for (const raw of sources) {
    if (typeof raw !== 'string') continue;
    const al = raw.match(/anilist\.co\/anime\/(\d+)/i);
    if (al) out.anilistId = al[1];
    const mal = raw.match(/myanimelist\.net\/anime\/(\d+)/i);
    if (mal) out.malId = mal[1];
    const kit = raw.match(/kitsu\.(?:io|app)\/anime\/(\d+)/i);
    if (kit) out.kitsuId = kit[1];
    const anidb = raw.match(/anidb\.net\/anime\/(\d+)/i);
    if (anidb) out.anidbId = anidb[1];
  }
  return out;
}

export class AnimeOfflineDbProvider implements MediaProvider {
  public readonly id = 'anime_offline_db';
  private enabled = true;
  private priority = 54;
  private syncIntervalHours = 24;

  private byAnilist = new Map<string, AnimeCrossRefEntry>();
  private byMal = new Map<string, AnimeCrossRefEntry>();
  private byKitsu = new Map<string, AnimeCrossRefEntry>();
  private byTitle = new Map<string, AnimeCrossRefEntry>();
  private totalIndexed = 0;

  async initialize(): Promise<void> {
    this.loadFromDisk();
    addProviderLog(
      this.id,
      'info',
      this.totalIndexed > 0
        ? `anime-offline-database carregado do índice local (${this.totalIndexed} animes).`
        : 'anime-offline-database pronto para sincronização diária de cruzamento de IDs.',
    );
  }

  getManifest(): ProviderManifest {
    return {
      id: this.id,
      name: 'Anime Offline Database',
      description: 'Índice aberto de cruzamento de IDs entre AniList, MyAnimeList (Jikan), Kitsu e AniDB.',
      version: '1.0.0',
      officialUrl: 'https://github.com/manami-project/anime-offline-database',
      docsUrl: 'https://github.com/manami-project/anime-offline-database',
      categories: ['metadata'],
      capabilities: ['details'],
      authType: 'none',
      requiresKey: false,
      keyConfigured: true,
      rateLimitPerMinute: 6,
      countries: ['GLOBAL'],
      languages: ['ja', 'en'],
      mediaTypes: ['anime'],
      supportsDownload: false,
      supportsDirectPlay: false,
      supportsEmbed: false,
      hasAds: false,
      license: 'MIT / Open Data (manami-project)',
      attributionRequired: 'Cruzamento de IDs de anime por manami-project/anime-offline-database.',
      priority: this.priority,
      enabled: this.enabled,
      cacheTtlSeconds: SOURCE_TTL_SECONDS.anime_offline_db,
      syncIntervalHours: this.syncIntervalHours,
    };
  }

  getCapabilities(): ProviderCapability[] {
    return ['details'];
  }

  updateConfig(patch: { enabled?: boolean; priority?: number; syncIntervalHours?: number }): void {
    if (typeof patch.enabled === 'boolean') this.enabled = patch.enabled;
    if (typeof patch.priority === 'number') this.priority = patch.priority;
    if (typeof patch.syncIntervalHours === 'number') this.syncIntervalHours = patch.syncIntervalHours;
  }

  private indexEntries(entries: AnimeCrossRefEntry[]): void {
    this.byAnilist.clear();
    this.byMal.clear();
    this.byKitsu.clear();
    this.byTitle.clear();
    for (const e of entries) {
      if (e.anilistId) this.byAnilist.set(e.anilistId, e);
      if (e.malId) this.byMal.set(e.malId, e);
      if (e.kitsuId) this.byKitsu.set(e.kitsuId, e);
      const normTitle = e.title.toLowerCase().trim();
      if (normTitle && !this.byTitle.has(normTitle)) {
        this.byTitle.set(normTitle, e);
      }
    }
    this.totalIndexed = entries.length;
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(INDEX_PATH)) return;
      const raw = JSON.parse(fs.readFileSync(INDEX_PATH, 'utf8')) as StoredAnimeOfflineIndex;
      if (Array.isArray(raw.entries)) {
        this.indexEntries(raw.entries);
      }
    } catch {
      // ignore corrupted cache; next daily run rebuilds it
    }
  }

  async runDailyImport(maxEntries = 12_000): Promise<{ imported: number; updatedAt: string }> {
    if (!this.enabled) return { imported: 0, updatedAt: new Date().toISOString() };
    const json = await fetchWithResilience<{ data?: { title?: string; sources?: string[] }[] }>(
      this.id,
      SOURCE_URL,
      { headers: { 'User-Agent': 'LuminaPlay/2.0 (Anime ID Indexer)' } },
      25_000,
      1,
    );
    const rawList = Array.isArray(json.data) ? json.data : [];

    const compact: AnimeCrossRefEntry[] = [];
    for (const item of rawList) {
      const ids = extractIdsFromSources(item.sources);
      const idCount = Number(Boolean(ids.anilistId)) + Number(Boolean(ids.malId)) + Number(Boolean(ids.kitsuId));
      if (idCount >= 2 && item.title) {
        compact.push({ title: item.title, ...ids });
      }
      if (compact.length >= maxEntries) break;
    }

    this.indexEntries(compact);
    const updatedAt = new Date().toISOString();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const tmpPath = `${INDEX_PATH}.tmp`;
    fs.writeFileSync(
      tmpPath,
      JSON.stringify({ updatedAt, totalEntries: compact.length, entries: compact }),
      'utf8',
    );
    fs.renameSync(tmpPath, INDEX_PATH);

    addProviderLog(this.id, 'info', `Índice anime-offline-database atualizado (${compact.length} cruzamentos de IDs).`);
    return { imported: compact.length, updatedAt };
  }

  crossReference(externalIds: ExternalIds, title?: string): Partial<ExternalIds> {
    if (!this.enabled || this.totalIndexed === 0) return {};
    const hit =
      (externalIds.anilistId ? this.byAnilist.get(externalIds.anilistId) : undefined) ||
      (externalIds.malId ? this.byMal.get(externalIds.malId) : undefined) ||
      (externalIds.kitsuId ? this.byKitsu.get(externalIds.kitsuId) : undefined) ||
      (title ? this.byTitle.get(title.toLowerCase().trim()) : undefined);

    if (!hit) return {};
    return {
      anilistId: externalIds.anilistId || hit.anilistId,
      malId: externalIds.malId || hit.malId,
      kitsuId: externalIds.kitsuId || hit.kitsuId,
    };
  }

  getIndexedCount(): number {
    return this.totalIndexed;
  }

  async healthCheck(): Promise<ProviderHealth> {
    const h = buildProviderHealth(this.getManifest());
    h.catalogCount = this.totalIndexed;
    return h;
  }

  async disconnect(): Promise<void> {
    this.enabled = false;
  }
}
