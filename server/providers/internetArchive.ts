import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  MediaType,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ResolvedSource,
  StreamVariant,
  SubtitleTrack,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, defaultValidateStream, type MediaProvider } from './base.ts';

interface ArchiveDoc {
  identifier: string;
  title?: string;
  description?: string | string[];
  creator?: string | string[];
  year?: number | string;
  date?: string;
  collection?: string | string[];
  subject?: string | string[];
  language?: string | string[];
  licenseurl?: string;
  rights?: string;
  avg_rating?: number;
  downloads?: number;
}

interface ArchiveSearchResponse {
  response?: {
    docs?: ArchiveDoc[];
  };
}

interface ArchiveMetadataFile {
  name: string;
  format?: string;
  size?: string;
  length?: string;
  height?: string;
  width?: string;
  source?: string;
}

interface ArchiveMetadataResponse {
  metadata?: {
    identifier?: string;
    title?: string;
    description?: string | string[];
    creator?: string | string[];
    year?: string | number;
    date?: string;
    collection?: string | string[];
    subject?: string | string[];
    language?: string | string[];
    licenseurl?: string;
    rights?: string;
    runtime?: string;
    'access-restricted-item'?: string;
  };
  files?: ArchiveMetadataFile[];
}

function asArray(val: string | string[] | undefined): string[] {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function parseLicense(meta: { licenseurl?: string; rights?: string; collection?: string | string[]; creator?: string | string[]; identifier?: string }): LicenseInfo {
  const licUrl = (meta.licenseurl || '').toLowerCase();
  const rights = (meta.rights || '').toLowerCase();
  const cols = asArray(meta.collection).map((c) => c.toLowerCase());

  const isPublicDomain =
    licUrl.includes('publicdomain') ||
    licUrl.includes('/zero/') ||
    rights.includes('public domain') ||
    cols.some((c) => c.includes('public_domain') || c.includes('feature_films') || c.includes('silent_films') || c.includes('classic_tv') || c.includes('animationandcartoons') || c.includes('sci_fi_horror') || c.includes('film_noir'));

  const isCC = licUrl.includes('creativecommons.org/licenses/');
  const verified = isPublicDomain || isCC;

  let name = 'Licença não verificada';
  if (licUrl.includes('publicdomain/mark') || isPublicDomain) name = 'Domínio Público (Internet Archive)';
  else if (licUrl.includes('publicdomain/zero')) name = 'CC0 1.0 Domínio Público';
  else if (licUrl.includes('by-sa')) name = 'Creative Commons BY-SA';
  else if (licUrl.includes('by-nc')) name = 'Creative Commons BY-NC';
  else if (licUrl.includes('/by/')) name = 'Creative Commons BY';

  const author = asArray(meta.creator)[0] || 'Acervo Internet Archive';
  return {
    name,
    url: meta.licenseurl || 'https://archive.org/about/terms.php',
    attribution: `${author} via Internet Archive`,
    author,
    sourceUrl: meta.identifier ? `https://archive.org/details/${encodeURIComponent(meta.identifier)}` : 'https://archive.org',
    allowsDirectPlay: verified,
    allowsDownload: verified,
    hasAds: false,
    verified,
  };
}

function inferMediaType(cols: string[], subjects: string[]): MediaType {
  const joined = [...cols, ...subjects].join(' ').toLowerCase();
  if (joined.includes('short') || joined.includes('cartoon') || joined.includes('animation')) return 'short';
  if (joined.includes('television') || joined.includes('classic_tv')) return 'series';
  return 'movie';
}

function parseGenres(subjects: string[], cols: string[]): string[] {
  const genres = new Set<string>();
  const combined = [...subjects, ...cols].join(' ').toLowerCase();
  if (combined.includes('sci-fi') || combined.includes('science fiction')) genres.add('Ficção científica');
  if (combined.includes('horror') || combined.includes('terror')) genres.add('Terror');
  if (combined.includes('noir') || combined.includes('thriller') || combined.includes('mystery')) genres.add('Suspense');
  if (combined.includes('crime')) genres.add('Crime');
  if (combined.includes('comedy')) genres.add('Comédia');
  if (combined.includes('drama')) genres.add('Drama');
  if (combined.includes('animation') || combined.includes('cartoon')) genres.add('Animação');
  if (combined.includes('western')) genres.add('Faroeste');
  if (combined.includes('action')) genres.add('Ação');
  if (combined.includes('adventure')) genres.add('Aventura');
  if (combined.includes('fantasy')) genres.add('Fantasia');
  if (combined.includes('musical')) genres.add('Musical');
  if (combined.includes('war')) genres.add('Guerra');
  if (combined.includes('romance')) genres.add('Romance');
  if (genres.size === 0) genres.add('Drama');
  return Array.from(genres).slice(0, 4);
}

function parseDurationMinutes(raw?: string): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (/^\d+(\.\d+)?$/.test(trimmed)) {
    const secs = parseFloat(trimmed);
    return secs > 300 ? Math.round(secs / 60) : Math.round(secs);
  }
  const parts = trimmed.split(':').map(Number);
  if (parts.length === 3 && parts.every((n) => !Number.isNaN(n))) {
    return Math.round(parts[0] * 60 + parts[1] + parts[2] / 60);
  }
  if (parts.length === 2 && parts.every((n) => !Number.isNaN(n))) {
    return Math.round(parts[0] + parts[1] / 60);
  }
  return undefined;
}

export class InternetArchiveProvider implements MediaProvider {
  public readonly id = 'internet_archive';
  private manifest: ProviderManifest = {
    id: 'internet_archive',
    name: 'Internet Archive',
    description: 'Filmes de ficção em domínio público, clássicos restaurados, séries clássicas e animações com reprodução direta autorizada.',
    version: '1.0.0',
    officialUrl: 'https://archive.org',
    docsUrl: 'https://archive.org/developers/',
    categories: ['catalog', 'metadata', 'streaming', 'subtitle'],
    capabilities: ['search', 'discover', 'trending', 'catalog', 'details', 'streams', 'subtitles', 'validateStream'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 60,
    countries: ['GLOBAL', 'BR'],
    languages: ['en', 'pt', 'es', 'fr', 'de'],
    mediaTypes: ['movie', 'short', 'series'],
    supportsDownload: true,
    supportsDirectPlay: true,
    supportsEmbed: true,
    hasAds: false,
    license: 'Domínio Público / Creative Commons',
    attributionRequired: 'Créditos ao criador e Internet Archive (archive.org)',
    priority: 95,
    enabled: true,
    cacheTtlSeconds: 1800,
    syncIntervalHours: 12,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor Internet Archive inicializado.');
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

  private mapDocToMedia(doc: ArchiveDoc): MediaItem | null {
    if (!doc.identifier || !doc.title) return null;
    const cols = asArray(doc.collection);
    const subjects = asArray(doc.subject);
    if (
      cols.some(
        (c) =>
          c.toLowerCase().includes('inlibrary') ||
          c.toLowerCase().includes('printdisabled') ||
          c.toLowerCase().includes('newsandpublicaffairs') ||
          c.toLowerCase().includes('documentaryfilms') ||
          c.toLowerCase().includes('prelinger'),
      )
    ) {
      return null;
    }
    // Descartar documentários, filmes educacionais, cinejornais, palestras, comerciais e clipes soltos
    const textBlob = `${doc.title} ${subjects.join(' ')} ${cols.join(' ')}`.toLowerCase();
    if (
      /\b(documentary|documentaries|document[aá]rio|non-?fiction|educational|educacional|prelinger|newsreel|universal newsreel|pathe news|lecture|keynote|sermon|webinar|conference talk|press conference|reportage|reportagem|actuality|commercials|tv commercial|music video|home movies)\b/i.test(
        textBlob,
      )
    ) {
      return null;
    }
    const license = parseLicense(doc);
    const yearNum = doc.year ? parseInt(String(doc.year), 10) : doc.date ? parseInt(doc.date.slice(0, 4), 10) : undefined;
    const validYear = yearNum && yearNum >= 1890 && yearNum <= 2030 ? yearNum : undefined;
    const descRaw = asArray(doc.description).join(' ');
    const synopsis = sanitizeText(descRaw, 380) || 'Obra audiovisual disponível no acervo aberto do Internet Archive.';
    const mediaType = inferMediaType(cols, subjects);
    const titleLower = doc.title.toLowerCase();
    const isTrailer = /\b(trailer|teaser|preview)\b/i.test(titleLower);
    const contentKind: MediaItem['contentKind'] = isTrailer
      ? 'trailer'
      : mediaType === 'short'
        ? 'short'
        : 'feature';
    const rating = typeof doc.avg_rating === 'number' && doc.avg_rating > 0 ? Number((doc.avg_rating * 2).toFixed(1)) : undefined;
    const langs = asArray(doc.language).slice(0, 3);
    const hasPt = langs.some((l) => /por|pt/i.test(l)) || /brasil|brazil|portugu[eê]s/i.test(`${doc.title} ${subjects.join(' ')}`);

    return {
      id: `ia:${doc.identifier}`,
      providerId: this.id,
      providerName: this.manifest.name,
      mediaType,
      contentKind,
      title: sanitizeText(doc.title, 160),
      originalTitle: sanitizeText(doc.title, 160),
      synopsis,
      year: validYear,
      releaseDate: doc.date?.slice(0, 10),
      releaseType: 'archive',
      territory: hasPt ? 'BR' : 'GLOBAL',
      addedAt: new Date().toISOString(),
      lastVerifiedAt: new Date().toISOString(),
      rating,
      ratingSource: rating ? 'Internet Archive' : undefined,
      genres: parseGenres(subjects, cols),
      languages: langs.length > 0 ? langs : ['en'],
      hasPortugueseAudio: hasPt,
      country: hasPt ? 'Brasil' : undefined,
      posterUrl: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
      backdropUrl: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
      thumbnailUrl: `https://archive.org/services/img/${encodeURIComponent(doc.identifier)}`,
      qualityLabel: 'HD / MP4',
      hasAds: false,
      hasUnknownAds: false,
      isFree: true,
      isPlayable: license.verified && !isTrailer,
      availability: license.verified && !isTrailer ? 'free_ad_free' : 'pending_validation',
      externalIds: { archiveId: doc.identifier },
      license,
      sourceUrl: `https://archive.org/details/${encodeURIComponent(doc.identifier)}`,
      provenance: ['Internet Archive'],
    };
  }

  private async queryArchive(q: string, rows: number, sort = 'downloads desc', page = 1): Promise<MediaItem[]> {
    if (!this.manifest.enabled) return [];
    const safePage = Math.max(1, Math.min(50, page));
    const cacheKey = `ia:q:${q}:${rows}:${sort}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const params = new URLSearchParams({
        q,
        output: 'json',
        rows: String(rows),
        page: String(safePage),
        'sort[]': sort,
      });
      for (const fl of ['identifier', 'title', 'description', 'creator', 'year', 'date', 'collection', 'subject', 'language', 'licenseurl', 'rights', 'avg_rating', 'downloads']) {
        params.append('fl[]', fl);
      }

      const url = `https://archive.org/advancedsearch.php?${params.toString()}`;
      const data = await fetchWithResilience<ArchiveSearchResponse>(this.id, url);
      const docs = data.response?.docs || [];
      const items = docs.map((d) => this.mapDocToMedia(d)).filter((x): x is MediaItem => x !== null);
      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, items.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, items.filter((i) => i.isPlayable).length);
      return items;
    });
  }

  async getTrending(limit = 20, page = 1): Promise<MediaItem[]> {
    const q = 'mediatype:movies AND (collection:feature_films OR collection:sci_fi_horror OR collection:film_noir OR collection:classic_tv OR collection:animationandcartoons) AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -collection:prelinger AND -subject:newsreel AND -subject:documentary';
    return this.queryArchive(q, limit, 'downloads desc', page);
  }

  async getCatalog(category = 'classics', limit = 20, page = 1): Promise<MediaItem[]> {
    let q = 'mediatype:movies AND (collection:feature_films OR collection:sci_fi_horror OR collection:film_noir) AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -collection:prelinger AND -subject:newsreel AND -subject:documentary';
    let sort = 'downloads desc';
    if (category === 'animation') {
      q = 'mediatype:movies AND collection:animationandcartoons AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -subject:documentary';
    } else if (category === 'blender_open') {
      q = 'identifier:(BigBuckBunny_328 OR Sintel OR Tears-of-Steel OR ElephantsDream OR CosmosLaundromatFirstCycle OR Spring_2019_Blender_Open_Movie)';
    } else if (category === 'scifi') {
      q = 'mediatype:movies AND collection:sci_fi_horror AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -subject:documentary';
    } else if (category === 'noir') {
      q = 'mediatype:movies AND collection:film_noir AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -subject:documentary';
    } else if (category === 'shorts') {
      q = 'mediatype:movies AND (collection:short_films OR collection:animationandcartoons) AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -collection:prelinger AND -subject:newsreel AND -subject:documentary';
    } else if (category === 'classic_tv') {
      q = 'mediatype:movies AND collection:classic_tv AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -subject:documentary';
    } else if (category === 'brazilian' || category === 'portuguese') {
      q = 'mediatype:movies AND (language:por OR language:Portuguese OR subject:Brazil OR subject:Brasil OR title:Brasil) AND (collection:feature_films OR collection:animationandcartoons OR collection:classic_tv) AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -subject:documentary';
    } else if (category === 'recent_added') {
      q = 'mediatype:movies AND (collection:feature_films OR collection:classic_tv OR collection:animationandcartoons) AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -subject:newsreel AND -subject:documentary';
      sort = 'addeddate desc';
    }
    return this.queryArchive(q, limit, sort, page);
  }

  async search(query: string, limit = 16, page = 1): Promise<MediaItem[]> {
    const safe = query.replace(/["'()[\]{}:\\]/g, ' ').trim();
    if (!safe) return [];
    const q = `mediatype:movies AND (collection:feature_films OR collection:classic_tv OR collection:animationandcartoons OR collection:sci_fi_horror OR collection:film_noir OR collection:short_films) AND format:(MPEG4 OR h.264) AND -collection:inlibrary AND -collection:documentaryfilms AND -collection:prelinger AND -subject:documentary AND (title:(${safe}) OR subject:(${safe}) OR creator:(${safe}))`;
    return this.queryArchive(q, limit, 'downloads desc', page);
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    if (!this.manifest.enabled) return null;
    const cacheKey = `ia:details:${nativeId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const metaRes = await fetchWithResilience<ArchiveMetadataResponse>(
        this.id,
        `https://archive.org/metadata/${encodeURIComponent(nativeId)}`,
      );

      const meta = metaRes.metadata;
      if (!meta || !meta.title) return null;

      if (meta['access-restricted-item'] === 'true') {
        addProviderLog(this.id, 'warn', `Item restrito bloqueado para reprodução livre: ${nativeId}`);
        return null;
      }

      const cols = asArray(meta.collection);
      const subjects = asArray(meta.subject);
      const license = parseLicense({ ...meta, identifier: nativeId });
      const files = metaRes.files || [];
      const primaryLang = asArray(meta.language)[0] || 'en';
      const hasPt = asArray(meta.language).some((l) => /por|pt/i.test(l));

      // Detect multi-episode public-domain TV series (e.g. SherlockHolmes1954 with 39 distinct episode MP4s)
      const baseMediaType = inferMediaType(cols, subjects);
      const isSeriesHint =
        baseMediaType === 'series' ||
        /series|episodes|season|classic_tv|television|bonanza|sherlock|serial/i.test(
          `${meta.title || ''} ${cols.join(' ')} ${subjects.join(' ')}`,
        );
      const episodeFiles = this.extractMultiEpisodeFiles(files, isSeriesHint);
      const isMultiEpisodeSeries = license.verified && episodeFiles.length >= 2;

      const sources = this.extractSourcesFromFiles(nativeId, files, license, primaryLang);
      const yearNum = meta.year ? parseInt(String(meta.year), 10) : meta.date ? parseInt(meta.date.slice(0, 4), 10) : undefined;
      const validYear = yearNum && yearNum >= 1890 && yearNum <= 2030 ? yearNum : undefined;

      const mp4File = files.find((f) => f.name.toLowerCase().endsWith('.mp4') && f.length);
      const durationMinutes = parseDurationMinutes(meta.runtime) ?? parseDurationMinutes(mp4File?.length);

      let mediaType = isMultiEpisodeSeries ? 'series' : inferMediaType(cols, subjects);
      if (!isMultiEpisodeSeries && durationMinutes && durationMinutes < 42 && mediaType === 'movie') {
        mediaType = 'short';
      }

      let seasons: MediaDetails['seasons'];
      let totalEpisodes: number | undefined;
      let isCompleteSeries = false;

      if (isMultiEpisodeSeries) {
        const epItems = episodeFiles.map((ef, idx) => {
          const epNum = idx + 1;
          const cleanName = ef.name
            .replace(/\.(mp4|webm|ogv)$/i, '')
            .replace(/^.*?(?:s\d+e\d+|\b0?\d{1,2}\b)\s*[-–._]?\s*/i, '')
            .replace(/_/g, ' ')
            .trim();
          const epDur = parseDurationMinutes(ef.length) || durationMinutes || 26;
          const rawH = parseInt(ef.height || '0', 10);
          const res = rawH > 0 ? normalizeResolution(rawH) : 480;
          const epFormat: StreamVariant['format'] = ef.name.toLowerCase().endsWith('.webm') ? 'webm' : 'mp4';
          const epSource: ResolvedSource = {
            id: `ia-ep-src-${nativeId}-${epNum}`,
            providerId: this.id,
            providerName: this.manifest.name,
            editionName: `Episódio ${epNum} (Arquivo Verificado)`,
            playbackType: 'direct',
            variants: [
              {
                url: `https://archive.org/download/${encodeURIComponent(nativeId)}/${encodeURIComponent(ef.name)}`,
                resolution: res,
                label: `${res}p (${epFormat.toUpperCase()})`,
                format: epFormat,
                codec: epFormat === 'webm' ? 'VP9 / Opus' : 'H.264 / AAC',
                sizeBytes: ef.size ? parseInt(ef.size, 10) : undefined,
              },
            ],
            bestResolution: res,
            format: epFormat,
            codec: epFormat === 'webm' ? 'VP9 / Opus' : 'H.264 / AAC',
            language: hasPt ? 'pt-BR' : primaryLang,
            dubbed: hasPt,
            subtitled: false,
            subtitles: [],
            audioTracks: [{ id: 'default', label: hasPt ? 'Português' : `Original (${primaryLang})`, language: primaryLang }],
            sizeBytes: ef.size ? parseInt(ef.size, 10) : undefined,
            estimatedSpeedMs: 260,
            stabilityScore: 94,
            allowsDownload: true,
            hasAds: false,
            origin: 'public_domain',
            license,
            indicators: ['direct_play', 'most_stable'],
            score: { total: 88, stability: 23, quality: 16, language: 14, speed: 13, subtitles: 6, compatibility: 10 },
            validatedAt: new Date().toISOString(),
          };
          return {
            id: `ia-ep:${nativeId}:1:${epNum}`,
            seasonNumber: 1,
            episodeNumber: epNum,
            title: cleanName || `Episódio ${epNum}`,
            synopsis: `Episódio ${epNum} de ${sanitizeText(meta.title || '', 100)} disponível gratuitamente em domínio público no Internet Archive.`,
            durationMinutes: epDur,
            thumbnailUrl: `https://archive.org/services/img/${encodeURIComponent(nativeId)}`,
            isPlayable: true,
            availability: 'free_ad_free' as const,
            sources: [epSource],
          };
        });

        totalEpisodes = epItems.length;
        isCompleteSeries = epItems.length >= 2;
        seasons = [
          {
            id: `ia-s1-${nativeId}`,
            seasonNumber: 1,
            name: `Temporada 1 (${epItems.length} episódios disponíveis)`,
            episodeCount: epItems.length,
            premiereDate: meta.date?.slice(0, 10),
            posterUrl: `https://archive.org/services/img/${encodeURIComponent(nativeId)}`,
            episodes: epItems,
          },
        ];
      }

      const primarySources = isMultiEpisodeSeries && seasons?.[0]?.episodes[0]?.sources
        ? seasons[0].episodes[0].sources
        : sources;
      const playable = license.verified && primarySources.length > 0;
      const bestRes = primarySources[0]?.bestResolution;
      const hasPtSub = primarySources.some((s) => s.subtitles.some((sub) => sub.language.toLowerCase().startsWith('pt')));

      const details: MediaDetails = {
        id: `ia:${nativeId}`,
        providerId: this.id,
        providerName: this.manifest.name,
        mediaType,
        contentKind: mediaType === 'short' ? 'short' : 'feature',
        title: sanitizeText(meta.title, 180),
        originalTitle: sanitizeText(meta.title, 180),
        synopsis: sanitizeText(asArray(meta.description).join(' '), 1400) || 'Obra audiovisual do acervo aberto do Internet Archive.',
        year: validYear,
        releaseDate: meta.date?.slice(0, 10),
        releaseType: 'archive',
        territory: hasPt ? 'BR' : 'GLOBAL',
        addedAt: new Date().toISOString(),
        lastVerifiedAt: new Date().toISOString(),
        isCompleteSeries,
        expectedEpisodes: totalEpisodes,
        availableEpisodes: totalEpisodes,
        durationMinutes,
        genres: parseGenres(subjects, cols),
        languages: asArray(meta.language).slice(0, 4).length > 0 ? asArray(meta.language).slice(0, 4) : ['en'],
        hasPortugueseAudio: hasPt,
        hasPortugueseSubtitles: hasPtSub,
        posterUrl: `https://archive.org/services/img/${encodeURIComponent(nativeId)}`,
        backdropUrl: `https://archive.org/services/img/${encodeURIComponent(nativeId)}`,
        thumbnailUrl: `https://archive.org/services/img/${encodeURIComponent(nativeId)}`,
        qualityLabel: bestRes ? `${bestRes}p` : 'MP4',
        hasAds: false,
        hasUnknownAds: false,
        isFree: true,
        isPlayable: playable,
        availability: playable ? 'free_ad_free' : license.verified ? 'no_source' : 'pending_validation',
        externalIds: { archiveId: nativeId },
        license,
        sourceUrl: `https://archive.org/details/${encodeURIComponent(nativeId)}`,
        provenance: ['Internet Archive'],
        director: asArray(meta.creator)[0],
        studios: cols.slice(0, 3),
        totalSeasons: seasons?.length,
        totalEpisodes,
        seasons,
        cast: [],
        trailers: [],
        sources: playable ? primarySources : [],
        similar: [],
      };

      return details;
    });
  }

  private extractMultiEpisodeFiles(files: ArchiveMetadataFile[], isSeriesHint = false): ArchiveMetadataFile[] {
    const candidates = files.filter((f) => {
      const lower = f.name.toLowerCase();
      if (!lower.endsWith('.mp4') && !lower.endsWith('.webm')) return false;
      if (lower.includes('_512kb') || lower.includes('.ia.mp4') || lower.includes('sample') || lower.includes('trailer')) return false;
      const len = f.length ? parseFloat(f.length) : 0;
      if (len > 0 && len < 240) return false; // skip < 4 min clips
      return true;
    });
    if (candidates.length < 2) return [];

    // Group by normalized base stem (stripping resolution/codec/container variants like _720p, _1080p, .mov.mp4)
    const byStem = new Map<string, ArchiveMetadataFile>();
    for (const f of candidates) {
      const stem = f.name
        .toLowerCase()
        .replace(/\.(mp4|webm|ogv|mov|mkv|avi|mpg|mpeg|m4v)+/g, '')
        .replace(/[-_.\s]+(2160p|1080p|720p|576p|480p|360p|240p|4k|uhd|fhd|hd|sd|h264|x264|hevc|x265|av1|vp9|mpeg4|512kb|master|archive|full)+/g, '')
        .replace(/[^a-z0-9]+/g, ' ')
        .trim();
      if (!stem) continue;
      const existing = byStem.get(stem);
      const hNew = parseInt(f.height || '0', 10);
      const hOld = existing ? parseInt(existing.height || '0', 10) : -1;
      if (!existing || hNew > hOld) {
        byStem.set(stem, f);
      }
    }

    const uniqueEps = Array.from(byStem.values());
    if (uniqueEps.length < 2) return [];

    const hasEpisodePattern = uniqueEps.filter((f) =>
      /(?:s\d{1,2}e\d{1,2}|ep(?:isode)?[\s._-]*\d+|part[\s._-]*\d+|\b0?\d{2}\b)/i.test(f.name),
    ).length >= 2;

    if (!isSeriesHint && !hasEpisodePattern && uniqueEps.length < 3) {
      return [];
    }

    return uniqueEps
      .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))
      .slice(0, 50);
  }

  private extractSourcesFromFiles(
    nativeId: string,
    files: ArchiveMetadataFile[],
    license: LicenseInfo,
    language: string,
  ): ResolvedSource[] {
    if (!license.verified) return [];

    const subtitles: SubtitleTrack[] = files
      .filter((f) => /\.(vtt|srt)$/i.test(f.name))
      .slice(0, 8)
      .map((f, idx) => {
        const lower = f.name.toLowerCase();
        const isPt = lower.includes('.pt') || lower.includes('portug');
        const isEs = lower.includes('.es') || lower.includes('span');
        const lang = isPt ? 'pt-BR' : isEs ? 'es' : 'en';
        const fmt = lower.endsWith('.srt') ? 'srt' : 'vtt';
        return {
          id: `ia-sub-${idx}`,
          label: isPt ? 'Português' : isEs ? 'Espanhol' : 'Inglês',
          language: lang,
          format: fmt,
          url: `https://archive.org/download/${encodeURIComponent(nativeId)}/${encodeURIComponent(f.name)}`,
          providerId: this.id,
        };
      });

    const videoFiles = files
      .filter((f) => {
        const lower = f.name.toLowerCase();
        if (lower.includes('sample') || lower.includes('trailer')) return false;
        if (lower.includes('.ia.mp4') || lower.includes('_512kb.mp4')) {
          return true;
        }
        return lower.endsWith('.mp4') || lower.endsWith('.webm') || lower.endsWith('.ogv');
      })
      .sort((a, b) => {
        const hA = parseInt(a.height || '0', 10) || (a.name.includes('512kb') ? 360 : 720);
        const hB = parseInt(b.height || '0', 10) || (b.name.includes('512kb') ? 360 : 720);
        const mp4A = a.name.toLowerCase().endsWith('.mp4') ? 1 : 0;
        const mp4B = b.name.toLowerCase().endsWith('.mp4') ? 1 : 0;
        if (mp4A !== mp4B) return mp4B - mp4A;
        return hB - hA;
      });

    if (videoFiles.length === 0) return [];

    const variants: StreamVariant[] = [];
    const seenRes = new Set<string>();

    for (const vf of videoFiles) {
      const lower = vf.name.toLowerCase();
      const format: StreamVariant['format'] = lower.endsWith('.webm') ? 'webm' : lower.endsWith('.ogv') ? 'ogv' : 'mp4';
      const rawH = parseInt(vf.height || '0', 10);
      const resolution = rawH > 0 ? normalizeResolution(rawH) : lower.includes('512kb') ? 360 : 720;
      const key = `${format}:${resolution}`;
      if (seenRes.has(key)) continue;
      seenRes.add(key);

      variants.push({
        url: `https://archive.org/download/${encodeURIComponent(nativeId)}/${encodeURIComponent(vf.name)}`,
        resolution,
        label: `${resolution}p (${format.toUpperCase()})`,
        format,
        codec: format === 'webm' ? 'VP9 / Opus' : format === 'ogv' ? 'Theora / Vorbis' : 'H.264 / AAC',
        sizeBytes: vf.size ? parseInt(vf.size, 10) : undefined,
      });
    }

    const primary = variants[0];
    if (!primary) return [];

    const bestResolution = Math.max(...variants.map((v) => v.resolution));
    const isPtAudio = language.toLowerCase().startsWith('pt') || language.toLowerCase().includes('por');

    return [
      {
        id: `ia-src-${nativeId}`,
        providerId: this.id,
        providerName: this.manifest.name,
        editionName: 'Arquivo Original Verificado',
        playbackType: 'direct',
        variants,
        bestResolution,
        format: primary.format,
        codec: primary.codec || 'H.264 / AAC',
        language: isPtAudio ? 'pt-BR' : language || 'en',
        dubbed: isPtAudio,
        subtitled: subtitles.length > 0,
        subtitles,
        audioTracks: [{ id: 'default', label: isPtAudio ? 'Português' : `Original (${language || 'EN'})`, language: isPtAudio ? 'pt-BR' : language || 'en', codec: 'AAC' }],
        sizeBytes: primary.sizeBytes,
        estimatedSpeedMs: 280,
        stabilityScore: 94,
        allowsDownload: true,
        hasAds: false,
        origin: 'public_domain',
        license,
        indicators: ['direct_play', 'most_stable'],
        score: { total: 0, stability: 0, quality: 0, language: 0, speed: 0, subtitles: 0, compatibility: 0 },
        validatedAt: new Date().toISOString(),
      },
    ];
  }

  async getStreams(nativeId: string): Promise<ResolvedSource[]> {
    const details = await this.getDetails(nativeId);
    return details?.sources || [];
  }

  async validateStream(url: string) {
    return defaultValidateStream(url);
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, 'https://archive.org/advancedsearch.php?q=identifier:BigBuckBunny_328&output=json&rows=1&fl[]=identifier');
    } catch {
      // recorded by fetchWithResilience
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}

function normalizeResolution(h: number): number {
  if (h >= 2000) return 2160;
  if (h >= 1350) return 1440;
  if (h >= 1000) return 1080;
  if (h >= 680) return 720;
  if (h >= 440) return 480;
  if (h >= 320) return 360;
  if (h >= 210) return 240;
  return 144;
}
