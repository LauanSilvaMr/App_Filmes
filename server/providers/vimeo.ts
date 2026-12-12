import type {
  LicenseInfo,
  MediaDetails,
  MediaItem,
  NormalizedTitle,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ResolvedSource,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, getProviderMetrics, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { sanitizeText } from '../lib/ssrf.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';
import { normalizedToMediaDetails, normalizedToMediaItem } from './normalizedAdapter.ts';

interface VimeoVideo {
  uri?: string; // /videos/123456
  name?: string;
  description?: string | null;
  link?: string;
  duration?: number;
  created_time?: string;
  license?: string; // by, by-sa, by-nc, by-nc-sa, by-nd, by-nc-nd, cc0
  language?: string | null;
  pictures?: {
    sizes?: { width: number; link: string }[];
  };
  user?: { name?: string };
  tags?: { name: string }[];
}

interface VimeoListResponse {
  data?: VimeoVideo[];
}

const ALLOWED_CC_LICENSES = new Set(['by', 'by-sa', 'by-nc', 'by-nc-sa', 'by-nd', 'by-nc-nd', 'cc0']);

export class VimeoProvider implements MediaProvider {
  public readonly id = 'vimeo';
  private manifest: ProviderManifest = {
    id: 'vimeo',
    name: 'Vimeo (Curtas & Filmes CC)',
    description: 'Filmes e curtas-metragens independentes com licença Creative Commons no Vimeo, reproduzidos exclusivamente pelo player oficial incorporado. Em standby sem VIMEO_TOKEN.',
    version: '1.0.0',
    officialUrl: 'https://vimeo.com',
    docsUrl: 'https://developer.vimeo.com/api/reference',
    categories: ['catalog', 'streaming'],
    capabilities: ['search', 'catalog', 'details', 'streams'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.VIMEO_TOKEN),
    rateLimitPerMinute: 40,
    countries: ['GLOBAL', 'BR'],
    languages: ['en', 'pt', 'es', 'fr'],
    mediaTypes: ['movie', 'short'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: true,
    hasAds: false,
    license: 'Creative Commons / Official Vimeo Embed Player',
    attributionRequired: 'Obras Creative Commons via Vimeo (player oficial incorporado)',
    priority: 83,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.vimeo,
    syncIntervalHours: 24,
  };

  private getToken(): string {
    return (process.env.VIMEO_TOKEN || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getToken());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'Vimeo CC ativo (apenas filmes/curtas com licença Creative Commons via embed oficial).'
        : 'Vimeo CC em standby (defina VIMEO_TOKEN no servidor para ativar).',
    );
  }

  getManifest(): ProviderManifest {
    this.manifest.keyConfigured = Boolean(this.getToken());
    return { ...this.manifest };
  }

  updateConfig(patch: Partial<Pick<ProviderManifest, 'enabled' | 'priority' | 'syncIntervalHours'>>): void {
    this.manifest = { ...this.manifest, ...patch };
  }

  getCapabilities(): ProviderCapability[] {
    return [...this.manifest.capabilities];
  }

  private buildLicense(vimeoId: string, ccCode?: string, author?: string): LicenseInfo {
    const label = ccCode ? `Creative Commons (${ccCode.toUpperCase()})` : 'Creative Commons (Vimeo)';
    return {
      name: `${label} · Embed Oficial`,
      url: 'https://creativecommons.org/licenses/',
      attribution: `${author || 'Criador Vimeo'} · ${label}`,
      author,
      sourceUrl: `https://vimeo.com/${encodeURIComponent(vimeoId)}`,
      allowsDirectPlay: false,
      allowsDownload: false,
      hasAds: false,
      verified: true,
    };
  }

  private mapNormalized(v: VimeoVideo): NormalizedTitle | null {
    const idMatch = v.uri?.match(/\/videos\/(\d+)/);
    const vimeoId = idMatch?.[1];
    if (!vimeoId || !v.name) return null;
    if (!v.license || !ALLOWED_CC_LICENSES.has(v.license.toLowerCase())) return null;
    const textBlob = `${v.name} ${v.description || ''} ${(v.tags || []).map((t) => t.name).join(' ')}`.toLowerCase();
    if (
      /\b(documentary|documentaries|document[aá]rio|non-?fiction|educational|educacional|reportage|reportagem|interview|lecture|webinar|tutorial|keynote|podcast|unboxing|reel|showreel|commercial)\b/i.test(
        textBlob,
      )
    ) {
      return null;
    }

    const poster = v.pictures?.sizes?.find((s) => s.width >= 640)?.link || v.pictures?.sizes?.[0]?.link;
    const year = v.created_time ? parseInt(v.created_time.slice(0, 4), 10) : undefined;
    const embedUrl = `https://player.vimeo.com/video/${encodeURIComponent(vimeoId)}?dnt=1`;
    const watchUrl = v.link || `https://vimeo.com/${encodeURIComponent(vimeoId)}`;

    return {
      id: `vimeo:${vimeoId}`,
      source: this.id,
      type: 'movie',
      title: sanitizeText(v.name, 150),
      originalTitle: sanitizeText(v.name, 150),
      year: year && year >= 1990 ? year : undefined,
      overview: sanitizeText(
        v.description || `Filme/curta Creative Commons (${v.license.toUpperCase()}) de ${v.user?.name || 'autor independente'} no Vimeo.`,
        600,
      ),
      poster,
      backdrop: poster,
      genres: ['Creative Commons', 'Curta & Cinema Indie'],
      externalIds: { vimeo: vimeoId },
      streams: [
        {
          url: embedUrl,
          format: 'embed',
          quality: 'Vimeo HD',
          subtitles: [],
        },
      ],
      trailer: {
        site: 'Vimeo',
        videoId: vimeoId,
        embedUrl,
        watchUrl,
        title: sanitizeText(v.name, 120),
      },
      languages: [v.language || 'en'],
      updatedAt: new Date().toISOString(),
    };
  }

  async searchNormalized(query = 'short film animation', limit = 14, page = 1): Promise<NormalizedTitle[]> {
    const token = this.getToken();
    if (!this.manifest.enabled || !token) return [];
    const safePage = Math.max(1, Math.min(10, page));
    const cacheKey = `vimeo:cc:${query.toLowerCase()}:${limit}:p${safePage}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const qs = new URLSearchParams({
        query: query || 'short film',
        filter: 'CC',
        sort: 'relevant',
        per_page: String(Math.min(30, Math.max(10, limit * 2))),
        page: String(safePage),
        fields: 'uri,name,description,link,duration,created_time,license,language,pictures.sizes,user.name,tags.name',
      });
      const res = await fetchWithResilience<VimeoListResponse>(
        this.id,
        `https://api.vimeo.com/videos?${qs.toString()}`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.vimeo.*+json;version=3.4',
          },
        },
      );
      const list = (res.data || [])
        .filter((v) => !v.duration || v.duration >= 120) // descartar clipes curtíssimos
        .map((v) => this.mapNormalized(v))
        .filter((x): x is NormalizedTitle => x !== null)
        .slice(0, limit);

      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = Math.max(metrics.catalogCount, list.length);
      metrics.validSourceCount = Math.max(metrics.validSourceCount, list.length);
      return list;
    });
  }

  async getCatalog(_category = 'films', limit = 14, page = 1): Promise<MediaItem[]> {
    const list = await this.searchNormalized('short film animation cinema', limit, page);
    return list.map((n) => {
      const lic = this.buildLicense(n.externalIds.vimeo || n.id);
      return normalizedToMediaItem(n, {
        providerName: 'Vimeo CC',
        license: lic,
        sourceUrl: lic.sourceUrl,
        isFree: true,
        hasAds: false,
        releaseType: 'digital',
      });
    });
  }

  async search(query: string, limit = 12, page = 1): Promise<MediaItem[]> {
    if (!query.trim()) return [];
    const list = await this.searchNormalized(`${query.trim()} film`, limit, page);
    return list.map((n) => {
      const lic = this.buildLicense(n.externalIds.vimeo || n.id);
      return normalizedToMediaItem(n, {
        providerName: 'Vimeo CC',
        license: lic,
        sourceUrl: lic.sourceUrl,
        isFree: true,
        hasAds: false,
        releaseType: 'digital',
      });
    });
  }

  async getDetails(nativeId: string): Promise<MediaDetails | null> {
    const token = this.getToken();
    if (!this.manifest.enabled || !token || !/^\d+$/.test(nativeId)) return null;
    const cacheKey = `vimeo:detail:${nativeId}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const v = await fetchWithResilience<VimeoVideo>(
        this.id,
        `https://api.vimeo.com/videos/${encodeURIComponent(nativeId)}?fields=uri,name,description,link,duration,created_time,license,language,pictures.sizes,user.name,tags.name`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.vimeo.*+json;version=3.4',
          },
        },
      );
      const norm = this.mapNormalized(v);
      if (!norm) return null;
      const lic = this.buildLicense(nativeId, v.license, v.user?.name);
      return normalizedToMediaDetails(norm, {
        providerName: 'Vimeo CC',
        license: lic,
        sourceUrl: lic.sourceUrl,
        director: v.user?.name,
        isFree: true,
        hasAds: false,
        origin: 'open_license',
      });
    });
  }

  async getStreams(nativeId: string): Promise<ResolvedSource[]> {
    const d = await this.getDetails(nativeId);
    return d?.sources || [];
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getToken());
    if (!this.manifest.enabled || !this.manifest.keyConfigured) return buildProviderHealth(this.manifest);
    try {
      await this.searchNormalized('short film', 2, 1);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
