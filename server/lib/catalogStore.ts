import fs from 'node:fs';
import path from 'node:path';
import type { MediaItem, ProviderSyncState } from '../../src/shared/types.ts';

interface PersistedCatalogFile {
  version: number;
  updatedAt: string;
  items: MediaItem[];
  recentEpisodes: MediaItem[];
  syncStates: Record<string, ProviderSyncState>;
}

const DATA_DIR = path.resolve(process.cwd(), 'data');
const STATE_FILE = path.join(DATA_DIR, 'catalog-state.json');

function normalizeKey(str: string): string {
  return str
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Computes a deterministic deduplication key across providers using:
 * 1) Cross-provider external IDs (IMDb, TMDB, TVMaze, AniList, MAL, Archive, PeerTube, NASA, Wikimedia)
 * 2) Normalized (mediaType + originalTitle/title + year + episodeBadge) — prevents merging remakes or distinct episodes
 */
export function buildDedupKey(item: MediaItem): string {
  if (item.contentKind === 'episode' && item.episodeBadge) {
    const parent = item.parentSeriesId || normalizeKey(item.parentSeriesTitle || item.title);
    return `ep:${parent}:${item.episodeBadge.toLowerCase()}`;
  }
  if (item.externalIds.imdbId) return `imdb:${item.externalIds.imdbId}:${item.mediaType}`;
  if (item.externalIds.tmdbId) return `tmdb:${item.externalIds.tmdbId}:${item.mediaType}`;
  if (item.externalIds.tvmazeId) return `tvmaze:${item.externalIds.tvmazeId}`;
  if (item.externalIds.anilistId) return `anilist:${item.externalIds.anilistId}`;
  if (item.externalIds.malId) return `mal:${item.externalIds.malId}`;
  if (item.externalIds.kitsuId) return `kitsu:${item.externalIds.kitsuId}`;
  if (item.externalIds.shikimoriId) return `shiki:${item.externalIds.shikimoriId}`;
  if (item.externalIds.locId) return `loc:${item.externalIds.locId}`;
  if (item.externalIds.dailymotionId) return `dm:${item.externalIds.dailymotionId}`;
  if (item.externalIds.wikidataId) return `wd:${item.externalIds.wikidataId}`;
  if (item.externalIds.ancineId) return `ancine:${item.externalIds.ancineId}`;
  if (item.externalIds.iptvChannelId) return `iptv:${item.externalIds.iptvChannelId}`;
  if (item.externalIds.archiveId) return `ia:${item.externalIds.archiveId}`;
  if (item.externalIds.peertubeUuid) return `pt:${item.externalIds.peertubeHost || ''}:${item.externalIds.peertubeUuid}`;
  if (item.externalIds.nasaId) return `nasa:${item.externalIds.nasaId}`;
  if (item.externalIds.wikimediaTitle) return `wm:${item.externalIds.wikimediaTitle}`;

  const normTitle = normalizeKey(item.originalTitle || item.title);
  return `fuzzy:${item.mediaType}:${normTitle}:${item.year || 'na'}`;
}

function mergeItems(existing: MediaItem, incoming: MediaItem): MediaItem {
  const preferIncomingPlayable = incoming.isPlayable && !existing.isPlayable;
  const primary = preferIncomingPlayable ? incoming : existing;
  const secondary = preferIncomingPlayable ? existing : incoming;

  const provenance = Array.from(new Set([...(existing.provenance || []), ...(incoming.provenance || [])]));
  const genres = Array.from(new Set([...(primary.genres || []), ...(secondary.genres || [])])).slice(0, 5);
  const languages = Array.from(new Set([...(primary.languages || []), ...(secondary.languages || [])])).slice(0, 5);
  const altTitles = Array.from(
    new Set([
      ...(existing.alternativeTitles || []),
      ...(incoming.alternativeTitles || []),
      existing.title !== incoming.title ? incoming.title : '',
      incoming.originalTitle || '',
      incoming.romanizedTitle || '',
    ].filter(Boolean)),
  ).slice(0, 6);

  return {
    ...secondary,
    ...primary,
    // Keep original inclusion date for "Chegaram ao Lumina" ordering
    addedAt: existing.addedAt || incoming.addedAt || new Date().toISOString(),
    lastVerifiedAt: incoming.lastVerifiedAt || existing.lastVerifiedAt || new Date().toISOString(),
    synopsis: primary.synopsis && primary.synopsis.length >= (secondary.synopsis?.length || 0) ? primary.synopsis : secondary.synopsis,
    posterUrl: primary.posterUrl || secondary.posterUrl,
    backdropUrl: primary.backdropUrl || secondary.backdropUrl,
    thumbnailUrl: primary.thumbnailUrl || secondary.thumbnailUrl,
    logoUrl: primary.logoUrl || secondary.logoUrl,
    bannerUrl: primary.bannerUrl || secondary.bannerUrl,
    rating: primary.rating ?? secondary.rating,
    ratingSource: primary.rating ? primary.ratingSource : secondary.ratingSource,
    releaseDate: primary.releaseDate || secondary.releaseDate,
    releaseType: primary.releaseType || secondary.releaseType,
    territory: primary.territory || secondary.territory,
    durationMinutes: primary.durationMinutes || secondary.durationMinutes,
    hasPortugueseAudio: Boolean(existing.hasPortugueseAudio || incoming.hasPortugueseAudio),
    hasPortugueseSubtitles: Boolean(existing.hasPortugueseSubtitles || incoming.hasPortugueseSubtitles),
    isPlayable: Boolean(existing.isPlayable || incoming.isPlayable),
    isFree: Boolean(existing.isFree || incoming.isFree),
    hasTrailer: Boolean(existing.hasTrailer || incoming.hasTrailer),
    isCompleteSeries: Boolean(existing.isCompleteSeries || incoming.isCompleteSeries),
    publicDomainVerified: Boolean(existing.publicDomainVerified || incoming.publicDomainVerified),
    expectedEpisodes: incoming.expectedEpisodes ?? existing.expectedEpisodes,
    availableEpisodes: Math.max(incoming.availableEpisodes || 0, existing.availableEpisodes || 0) || undefined,
    externalIds: { ...secondary.externalIds, ...primary.externalIds },
    genres,
    languages,
    alternativeTitles: altTitles.length > 0 ? altTitles : undefined,
    provenance,
  };
}

/**
 * Persistent, idempotent, deduplicated catalog repository with sync cursor tracking.
 * Survives server restarts without requiring external paid databases.
 */
class CatalogStore {
  private byDedupKey = new Map<string, MediaItem>();
  private byId = new Map<string, string>(); // item.id -> dedupKey
  private recentEpisodes = new Map<string, MediaItem>();
  private syncStates = new Map<string, ProviderSyncState>();
  private dirty = false;
  private flushTimer: NodeJS.Timeout | null = null;

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      if (!fs.existsSync(STATE_FILE)) return;
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as PersistedCatalogFile;
      if (Array.isArray(parsed.items)) {
        for (const item of parsed.items) {
          const dk = buildDedupKey(item);
          this.byDedupKey.set(dk, item);
          this.byId.set(item.id, dk);
        }
      }
      if (Array.isArray(parsed.recentEpisodes)) {
        for (const ep of parsed.recentEpisodes) {
          this.recentEpisodes.set(ep.id, ep);
        }
      }
      if (parsed.syncStates && typeof parsed.syncStates === 'object') {
        for (const [pid, st] of Object.entries(parsed.syncStates)) {
          this.syncStates.set(pid, st);
        }
      }
    } catch {
      // Corrupt or missing snapshot — start clean
    }
  }

  private scheduleFlush(): void {
    this.dirty = true;
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flushNow();
    }, 1500);
  }

  flushNow(): void {
    if (!this.dirty) return;
    this.dirty = false;
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const payload: PersistedCatalogFile = {
        version: 1,
        updatedAt: new Date().toISOString(),
        items: Array.from(this.byDedupKey.values()).slice(0, 2500),
        recentEpisodes: Array.from(this.recentEpisodes.values()).slice(0, 200),
        syncStates: Object.fromEntries(this.syncStates.entries()),
      };
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch {
      // Non-fatal disk write error
    }
  }

  upsertBatch(items: MediaItem[]): { inserted: number; updated: number; total: number } {
    let inserted = 0;
    let updated = 0;
    const nowIso = new Date().toISOString();

    for (const raw of items) {
      if (!raw || !raw.id || !raw.title) continue;
      const item: MediaItem = {
        ...raw,
        addedAt: raw.addedAt || nowIso,
        lastVerifiedAt: raw.lastVerifiedAt || nowIso,
      };
      const existingKeyById = this.byId.get(item.id);
      const dk = existingKeyById || buildDedupKey(item);
      const existing = this.byDedupKey.get(dk);

      if (existing) {
        const merged = mergeItems(existing, item);
        this.byDedupKey.set(dk, merged);
        this.byId.set(merged.id, dk);
        this.byId.set(item.id, dk);
        updated++;
      } else {
        this.byDedupKey.set(dk, item);
        this.byId.set(item.id, dk);
        inserted++;
      }
    }

    if (inserted > 0 || updated > 0) {
      this.scheduleFlush();
    }
    return { inserted, updated, total: this.byDedupKey.size };
  }

  upsertEpisodes(episodes: MediaItem[]): number {
    let added = 0;
    const nowIso = new Date().toISOString();
    for (const ep of episodes) {
      if (!ep.id) continue;
      const prev = this.recentEpisodes.get(ep.id);
      this.recentEpisodes.set(ep.id, {
        ...prev,
        ...ep,
        addedAt: prev?.addedAt || ep.addedAt || nowIso,
        lastVerifiedAt: nowIso,
      });
      if (!prev) added++;
    }
    if (episodes.length > 0) this.scheduleFlush();
    return added;
  }

  getAllItems(): MediaItem[] {
    return Array.from(this.byDedupKey.values());
  }

  getRecentEpisodes(): MediaItem[] {
    return Array.from(this.recentEpisodes.values()).sort((a, b) =>
      (b.releaseDate || b.addedAt || '').localeCompare(a.releaseDate || a.addedAt || ''),
    );
  }

  getById(id: string): MediaItem | undefined {
    const dk = this.byId.get(id);
    return dk ? this.byDedupKey.get(dk) : undefined;
  }

  getSyncState(providerId: string): ProviderSyncState {
    let st = this.syncStates.get(providerId);
    if (!st) {
      st = {
        providerId,
        page: 1,
        cursor: null,
        windowStart: null,
        windowEnd: null,
        lastRunAt: null,
        nextRunAt: null,
        totalImported: 0,
        lastError: null,
        status: 'idle',
      };
      this.syncStates.set(providerId, st);
    }
    return st;
  }

  updateSyncState(providerId: string, patch: Partial<ProviderSyncState>): ProviderSyncState {
    const cur = this.getSyncState(providerId);
    const next: ProviderSyncState = { ...cur, ...patch, providerId };
    this.syncStates.set(providerId, next);
    this.scheduleFlush();
    return next;
  }

  getAllSyncStates(): ProviderSyncState[] {
    return Array.from(this.syncStates.values());
  }

  getStats() {
    const all = this.getAllItems();
    const episodes = this.getRecentEpisodes();
    const byProvider: Record<string, { total: number; playable: number }> = {};

    let movies = 0;
    let series = 0;
    let animes = 0;
    let documentaries = 0;
    let shorts = 0;
    let playable = 0;
    let fullPlayableWorks = 0;
    let trailers = 0;
    let withoutSource = 0;
    let upcoming = 0;
    let freeItems = 0;
    let adFreeItems = 0;

    for (const it of all) {
      if (!byProvider[it.providerId]) byProvider[it.providerId] = { total: 0, playable: 0 };
      byProvider[it.providerId].total++;
      if (it.isPlayable) byProvider[it.providerId].playable++;

      if (it.mediaType === 'movie') movies++;
      else if (it.mediaType === 'series') series++;
      else if (it.mediaType === 'anime') animes++;
      else if (it.mediaType === 'documentary') documentaries++;
      else if (it.mediaType === 'short') shorts++;

      if (it.isPlayable) {
        playable++;
        if (it.contentKind !== 'trailer' && it.contentKind !== 'extra') {
          fullPlayableWorks++;
        }
      } else {
        withoutSource++;
      }
      if (it.hasTrailer || it.contentKind === 'trailer') trailers++;
      if (it.isUpcoming) upcoming++;
      if (it.isFree) freeItems++;
      if (!it.hasAds && !it.hasUnknownAds) adFreeItems++;
    }

    return {
      totalUnique: all.length,
      movies,
      series,
      animes,
      documentaries,
      shorts,
      episodes: episodes.length,
      playable,
      fullPlayableWorks,
      trailers,
      withoutSource,
      upcoming,
      freeItems,
      adFreeItems,
      byProvider,
    };
  }
}

export const catalogStore = new CatalogStore();
