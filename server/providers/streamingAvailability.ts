import type {
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  WatchProviderOffer,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import type { ExternalAvailabilityOffer } from './watchmode.ts';

interface StreamingAvailabilityOption {
  service?: {
    id?: string;
    name?: string;
    imageSet?: { lightThemeImage?: string; darkThemeImage?: string; whiteImage?: string };
  };
  type?: 'subscription' | 'free' | 'rent' | 'buy' | 'addon' | string;
  link?: string;
  expiresOn?: number;
}

interface StreamingAvailabilityShow {
  id?: string;
  imdbId?: string;
  tmdbId?: string;
  showType?: 'movie' | 'series';
  title?: string;
  originalTitle?: string;
  overview?: string;
  releaseYear?: number;
  firstAirYear?: number;
  genres?: { name: string }[];
  imageSet?: {
    verticalPoster?: { w480?: string; w360?: string };
    horizontalBackdrop?: { w720?: string };
  };
  streamingOptions?: Record<string, StreamingAvailabilityOption[]>;
}

interface StreamingAvailabilityChangeEntry {
  changeType?: 'new' | 'removed' | 'expiring' | 'updated';
  showId?: string;
  service?: { id?: string; name?: string; imageSet?: { darkThemeImage?: string } };
  timestamp?: number;
  link?: string;
}

interface StreamingAvailabilityChangesResponse {
  changes?: StreamingAvailabilityChangeEntry[];
  shows?: Record<string, StreamingAvailabilityShow>;
}

export class StreamingAvailabilityProvider implements MediaProvider {
  public readonly id = 'streaming_availability';
  private manifest: ProviderManifest = {
    id: 'streaming_availability',
    name: 'Streaming Availability (Movie of the Night)',
    description: 'Consulta sob demanda na ficha + novidades (entradas) e avisos de saída do catálogo no Brasil via endpoint /changes (ativa com STREAMING_AVAILABILITY_KEY).',
    version: '4.1.0',
    officialUrl: 'https://www.movieofthenight.com/about/api',
    docsUrl: 'https://docs.movieofthenight.com/',
    categories: ['availability', 'catalog'],
    capabilities: ['availability', 'trending'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.STREAMING_AVAILABILITY_KEY),
    rateLimitPerMinute: 30,
    countries: ['BR'],
    languages: ['pt-BR', 'en'],
    mediaTypes: ['movie', 'series'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'Streaming Availability API (Movie of the Night / RapidAPI)',
    attributionRequired: 'Disponibilidade e avisos de catálogo fornecidos por Streaming Availability API (Movie of the Night)',
    priority: 80,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.streaming_availability, // 12h
    syncIntervalHours: 12,
  };

  private getApiKey(): string {
    return (process.env.STREAMING_AVAILABILITY_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'Streaming Availability ativo (ficha sob demanda + /changes BR nos jobs).'
        : 'Streaming Availability em standby (defina STREAMING_AVAILABILITY_KEY no servidor para ativar).',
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

  /**
   * Novidades ('new') ou avisos de saída ('expiring') nos catálogos de streaming no BR.
   */
  async getCatalogChangesBR(changeType: 'new' | 'expiring', limit = 16): Promise<MediaItem[]> {
    const apiKey = this.getApiKey();
    if (!this.manifest.enabled || !apiKey) return [];

    const cacheKey = `streamavail:changes:br:${changeType}:${limit}`;
    return globalCache.getOrSetSWR(cacheKey, SOURCE_TTL_SECONDS.watch_providers, async () => {
      const url = `https://streaming-availability.p.rapidapi.com/changes?country=br&change_type=${encodeURIComponent(changeType)}&item_type=show&order_direction=${changeType === 'expiring' ? 'asc' : 'desc'}`;
      const data = await fetchWithResilience<StreamingAvailabilityChangesResponse>(this.id, url, {
        headers: {
          'X-RapidAPI-Key': apiKey,
          'X-RapidAPI-Host': 'streaming-availability.p.rapidapi.com',
        },
      });

      const shows = data.shows || {};
      const seen = new Set<string>();
      const out: MediaItem[] = [];

      for (const ch of data.changes || []) {
        const show = ch.showId ? shows[ch.showId] : undefined;
        if (!show?.title) continue;
        const key = show.imdbId || show.tmdbId || show.title;
        if (seen.has(key)) continue;
        seen.add(key);

        const mediaType: MediaItem['mediaType'] = show.showType === 'series' ? 'series' : 'movie';
        const tmdbNum = show.tmdbId?.replace(/^(movie|tv)\//, '');
        const dateIso = ch.timestamp ? new Date(ch.timestamp * 1000).toISOString().slice(0, 10) : undefined;
        const serviceName = ch.service?.name;
        const wp: WatchProviderOffer[] = serviceName
          ? [
              {
                name: serviceName,
                logo: ch.service?.imageSet?.darkThemeImage,
                type: 'flatrate',
                deeplink: ch.link,
                region: 'BR',
                source: 'Streaming Availability',
              },
            ]
          : [];

        out.push({
          id: tmdbNum
            ? `tmdb:${mediaType === 'series' ? 'tv' : 'movie'}:${tmdbNum}`
            : show.imdbId
              ? `cinemeta:${mediaType}:${show.imdbId}`
              : `sa:${show.id || key}`,
          providerId: this.id,
          providerName: 'Streaming Availability',
          mediaType,
          contentKind: 'feature',
          title: sanitizeText(show.title, 150),
          originalTitle: sanitizeText(show.originalTitle || show.title, 150),
          synopsis: sanitizeText(
            show.overview ||
              (changeType === 'expiring'
                ? `Últimos dias disponível em ${serviceName || 'streaming no Brasil'}.`
                : `Recém-adicionado em ${serviceName || 'streaming no Brasil'}.`),
            400,
          ),
          year: show.releaseYear || show.firstAirYear,
          releaseDate: dateIso,
          releaseDates: changeType === 'new' && dateIso ? { streamingBR: dateIso } : undefined,
          releaseType: 'digital',
          territory: 'BR',
          posterUrl: show.imageSet?.verticalPoster?.w480 || show.imageSet?.verticalPoster?.w360,
          backdropUrl: show.imageSet?.horizontalBackdrop?.w720 || show.imageSet?.verticalPoster?.w480,
          genres: (show.genres || []).map((g) => g.name).slice(0, 4),
          languages: ['pt-BR'],
          hasAds: false,
          isFree: false,
          isPlayable: false,
          availability: 'external_platform',
          watchProviders: wp.length > 0 ? wp : undefined,
          leavingDate: changeType === 'expiring' ? dateIso : undefined,
          leavingService: changeType === 'expiring' ? serviceName : undefined,
          externalIds: {
            imdbId: show.imdbId || undefined,
            tmdbId: tmdbNum || undefined,
          },
          provenance: ['Streaming Availability'],
        });
        if (out.length >= limit) break;
      }
      return out;
    });
  }

  /**
   * Called ONLY when opening a title's detail page or inside the daily alert job (never on catalog grid).
   */
  async getAvailabilityForTitle(params: {
    imdbId?: string;
    tmdbId?: string;
    mediaType?: 'movie' | 'series';
    country?: string;
  }): Promise<ExternalAvailabilityOffer[]> {
    const apiKey = this.getApiKey();
    if (!this.manifest.enabled || !apiKey) return [];

    const country = (params.country || 'br').toLowerCase();
    const lookupId = params.imdbId
      ? params.imdbId
      : params.tmdbId
        ? `${params.mediaType === 'series' ? 'tv' : 'movie'}/${params.tmdbId}`
        : null;
    if (!lookupId) return [];

    const cacheKey = `streamavail:${country}:${lookupId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const url = `https://streaming-availability.p.rapidapi.com/shows/${encodeURIComponent(lookupId)}?country=${encodeURIComponent(country)}`;
      const data = await fetchWithResilience<StreamingAvailabilityShow>(this.id, url, {
        headers: {
          'X-RapidAPI-Key': apiKey,
          'X-RapidAPI-Host': 'streaming-availability.p.rapidapi.com',
        },
      });

      const list = data.streamingOptions?.[country] || [];
      const seen = new Set<string>();
      const offers: ExternalAvailabilityOffer[] = [];
      for (const opt of list) {
        const name = opt.service?.name;
        if (!name) continue;
        const mappedType: ExternalAvailabilityOffer['type'] =
          opt.type === 'free' ? 'free' : opt.type === 'rent' ? 'rent' : opt.type === 'buy' ? 'buy' : 'flatrate';
        const key = `${name.toLowerCase()}:${mappedType}`;
        if (seen.has(key)) continue;
        seen.add(key);
        offers.push({
          name,
          logo: opt.service?.imageSet?.darkThemeImage || opt.service?.imageSet?.whiteImage,
          type: mappedType,
          url: opt.link,
          provider: 'Streaming Availability',
        });
      }
      return offers.slice(0, 12);
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
