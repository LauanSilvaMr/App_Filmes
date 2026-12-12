import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  NormalizedTitle,
  NormalizedTitleStream,
  ResolvedSource,
  StreamVariant,
  SubtitleTrack,
  TrailerItem,
} from '../../src/shared/types.ts';

function parseQualityNumber(quality: string): number {
  const m = quality.match(/(\d{3,4})p/i);
  if (m) return parseInt(m[1], 10);
  if (/4k|2160/i.test(quality)) return 2160;
  if (/1080|fhd/i.test(quality)) return 1080;
  if (/720|hd/i.test(quality)) return 720;
  if (/480|sd/i.test(quality)) return 480;
  return 720;
}

export function normalizedStreamsToResolvedSources(
  title: NormalizedTitle,
  providerName: string,
  license: LicenseInfo,
  origin: ResolvedSource['origin'] = 'open_license',
): ResolvedSource[] {
  if (!title.streams || title.streams.length === 0) return [];

  const grouped = new Map<string, NormalizedTitleStream[]>();
  for (const s of title.streams) {
    const key = s.format;
    const arr = grouped.get(key) || [];
    arr.push(s);
    grouped.set(key, arr);
  }

  const resolved: ResolvedSource[] = [];
  let idx = 0;
  for (const [format, list] of grouped.entries()) {
    idx++;
    const variants: StreamVariant[] = list.map((s) => ({
      url: s.url,
      resolution: parseQualityNumber(s.quality),
      label: s.quality || format.toUpperCase(),
      format: s.format,
      codec: s.format === 'hls' ? 'HLS (H.264/AAC)' : s.format === 'webm' ? 'VP9/Opus' : s.format === 'embed' ? 'Embed Oficial' : 'H.264/AAC',
      referrer: s.referrer,
      userAgent: s.userAgent,
    }));
    variants.sort((a, b) => b.resolution - a.resolution);

    const subtitles: SubtitleTrack[] = [];
    for (const s of list) {
      for (const sub of s.subtitles || []) {
        subtitles.push({
          id: `${title.source}-sub-${subtitles.length + 1}`,
          label: sub.label,
          language: sub.language,
          format: sub.format,
          url: sub.url,
          providerId: title.source,
        });
      }
    }

    const playbackType: ResolvedSource['playbackType'] =
      format === 'embed' ? 'embed' : format === 'hls' ? 'hls' : 'direct';

    resolved.push({
      id: `${title.source}-src-${title.id}-${idx}`,
      providerId: title.source,
      providerName,
      editionName:
        format === 'embed'
          ? `Player Oficial (${providerName})`
          : format === 'hls'
            ? `Stream HLS (${providerName})`
            : `Acervo Direto (${providerName})`,
      playbackType,
      variants,
      bestResolution: variants[0]?.resolution || 720,
      format: format as StreamVariant['format'],
      codec: variants[0]?.codec || 'H.264/AAC',
      language: title.languages?.[0] || 'pt-BR',
      dubbed: Boolean(title.languages?.some((l) => l.toLowerCase().startsWith('pt'))),
      subtitled: subtitles.length > 0,
      subtitles,
      audioTracks: [{ id: 'orig', label: `Áudio Original (${title.languages?.[0] || 'en'})`, language: title.languages?.[0] || 'en' }],
      estimatedSpeedMs: 260,
      stabilityScore: format === 'embed' ? 92 : 90,
      allowsDownload: format !== 'embed' && format !== 'hls' && license.allowsDownload,
      hasAds: license.hasAds,
      origin,
      license,
      indicators: format === 'embed' ? ['recommended'] : ['direct_play', 'most_stable'],
      score: { total: 86, stability: 22, quality: 16, language: 14, speed: 13, subtitles: subtitles.length > 0 ? 10 : 5, compatibility: 10 },
      validatedAt: title.updatedAt,
    });
  }

  return resolved;
}

export function normalizedToMediaItem(
  norm: NormalizedTitle,
  opts: {
    providerName: string;
    license?: LicenseInfo;
    sourceUrl?: string;
    isFree?: boolean;
    hasAds?: boolean;
    releaseType?: MediaItem['releaseType'];
    territory?: string;
    publicDomainVerified?: boolean;
  },
): MediaItem {
  const hasPlayableStream = norm.streams.length > 0;
  const hasAds = Boolean(opts.hasAds ?? opts.license?.hasAds ?? false);
  const isFree = opts.isFree ?? hasPlayableStream;
  const hasPt = Boolean(
    norm.languages?.some((l) => l.toLowerCase().startsWith('pt')) ||
      norm.country === 'BR' ||
      norm.country === 'Brasil',
  );

  const mediaType = norm.type;
  const contentKind: MediaItem['contentKind'] =
    norm.type === 'trailer' ? 'trailer' : 'feature';

  const bestDate =
    norm.releaseDates?.theatricalBR ||
    norm.releaseDates?.digitalBR ||
    norm.releaseDates?.streamingBR ||
    (norm.year ? `${norm.year}-01-01` : undefined);

  return {
    id: norm.id,
    providerId: norm.source,
    providerName: opts.providerName,
    mediaType,
    contentKind,
    title: norm.title,
    originalTitle: norm.originalTitle || norm.title,
    synopsis: norm.overview || `Título catalogado via ${opts.providerName}.`,
    year: norm.year,
    releaseDate: bestDate,
    releaseDates: norm.releaseDates,
    releaseType: opts.releaseType || (norm.type === 'trailer' ? 'digital' : 'archive'),
    territory: opts.territory || (norm.country === 'BR' ? 'BR' : 'GLOBAL'),
    addedAt: norm.updatedAt,
    lastVerifiedAt: norm.updatedAt,
    rating: norm.rating ?? norm.ratings?.imdb,
    ratingSource: norm.rating ? opts.providerName : norm.ratings?.imdb ? 'IMDb' : undefined,
    ratings: norm.ratings,
    watchProviders: norm.watchProviders,
    genres: norm.genres.length > 0 ? norm.genres.slice(0, 5) : [opts.providerName],
    languages: norm.languages && norm.languages.length > 0 ? norm.languages : ['en'],
    hasPortugueseAudio: hasPt,
    country: norm.country,
    posterUrl: norm.poster,
    backdropUrl: norm.backdrop || norm.poster,
    thumbnailUrl: norm.poster || norm.backdrop,
    logoUrl: norm.logo,
    qualityLabel: norm.streams[0]?.quality || (norm.trailer ? 'Trailer HD' : undefined),
    hasAds,
    hasUnknownAds: !hasPlayableStream && !opts.license,
    isFree,
    isPlayable: hasPlayableStream,
    hasTrailer: Boolean(norm.trailer),
    availability: hasPlayableStream
      ? hasAds
        ? 'free_with_ads'
        : 'free_ad_free'
      : 'external_platform',
    externalIds: {
      imdbId: norm.externalIds.imdb,
      tmdbId: norm.externalIds.tmdb,
      tvmazeId: norm.externalIds.tvmaze,
      traktId: norm.externalIds.trakt,
      simklId: norm.externalIds.simkl,
      anilistId: norm.externalIds.anilist,
      malId: norm.externalIds.mal,
      kitsuId: norm.externalIds.kitsu,
      shikimoriId: norm.externalIds.shikimori,
      locId: norm.externalIds.loc,
      europeanaId: norm.externalIds.europeana,
      vimeoId: norm.externalIds.vimeo,
      wikidataId: norm.externalIds.wikidata,
      ancineId: norm.externalIds.ancine,
    },
    license: opts.license,
    sourceUrl: opts.sourceUrl,
    provenance: [opts.providerName],
    publicDomainVerified: opts.publicDomainVerified,
    leavingDate: norm.leavingDate,
    leavingService: norm.leavingService,
  };
}

export function normalizedToMediaDetails(
  norm: NormalizedTitle,
  opts: {
    providerName: string;
    license?: LicenseInfo;
    sourceUrl?: string;
    isFree?: boolean;
    hasAds?: boolean;
    director?: string;
    studios?: string[];
    awards?: string;
    releaseType?: MediaItem['releaseType'];
    territory?: string;
    origin?: ResolvedSource['origin'];
    publicDomainVerified?: boolean;
  },
): MediaDetails {
  const base = normalizedToMediaItem(norm, opts);
  const defaultLicense: LicenseInfo = opts.license || {
    name: opts.providerName,
    sourceUrl: opts.sourceUrl,
    allowsDirectPlay: norm.streams.some((s) => s.format !== 'embed'),
    allowsDownload: false,
    hasAds: Boolean(opts.hasAds),
    verified: norm.streams.length > 0,
  };
  const sources = normalizedStreamsToResolvedSources(norm, opts.providerName, defaultLicense, opts.origin);
  const trailers: TrailerItem[] = norm.trailer
    ? [
        {
          id: `${norm.source}-tr-${norm.trailer.videoId || norm.id}`,
          name: norm.trailer.title || `Trailer Oficial — ${norm.title}`,
          site: norm.trailer.site,
          embedUrl: norm.trailer.embedUrl,
          watchUrl: norm.trailer.watchUrl,
        },
      ]
    : [];

  return {
    ...base,
    director: opts.director,
    studios: opts.studios,
    awards: opts.awards,
    cast: [],
    trailers,
    sources,
    similar: [],
  };
}
