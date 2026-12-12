import type {
  LiveChannelItem,
  LiveTvCatalogResponse,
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

interface IptvChannelRaw {
  id: string;
  name: string;
  alt_names?: string[];
  country?: string;
  categories?: string[];
  languages?: string[];
  logo?: string;
  website?: string;
  is_nsfw?: boolean;
}

interface IptvStreamRaw {
  channel: string | null;
  url: string;
  http_referrer?: string | null;
  referrer?: string | null;
  user_agent?: string | null;
  quality?: string | null;
  labels?: string[] | null;
}

interface IptvBlocklistRaw {
  channel: string;
  reason?: string;
}

interface IptvGuideRaw {
  channel: string | null;
  site?: string;
  url?: string;
  lang?: string;
}

interface IptvCategoryRaw {
  id: string;
  name: string;
}

interface IptvCountryRaw {
  code: string;
  name: string;
  languages?: string[];
}

interface IptvDatasetBundle {
  channels: LiveChannelItem[];
  countryNames: Map<string, string>;
  categoryNames: Map<string, string>;
  updatedAt: string;
}

const IPTV_BASE = 'https://iptv-org.github.io/api';

export class IptvOrgProvider implements MediaProvider {
  public readonly id = 'iptv_org';
  private manifest: ProviderManifest = {
    id: 'iptv_org',
    name: 'iptv-org (TV ao Vivo)',
    description: 'Diretório aberto de canais de TV ao vivo em HLS por país, categoria e idioma, com filtragem automática de blocklist.json e aviso de Geo-blocked / Not 24/7.',
    version: '1.0.0',
    officialUrl: 'https://github.com/iptv-org/iptv',
    docsUrl: 'https://github.com/iptv-org/api',
    categories: ['catalog', 'streaming'],
    capabilities: ['catalog', 'streams', 'search'],
    authType: 'none',
    requiresKey: false,
    keyConfigured: true,
    rateLimitPerMinute: 30,
    countries: ['BR', 'US', 'PT', 'GLOBAL'],
    languages: ['por', 'eng', 'spa'],
    mediaTypes: ['live'],
    supportsDownload: false,
    supportsDirectPlay: true,
    supportsEmbed: false,
    hasAds: false,
    license: 'The Unlicense / Canais abertos públicos (iptv-org)',
    attributionRequired: 'Lista pública de canais fornecida por iptv-org (github.com/iptv-org/iptv)',
    priority: 86,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.iptv_org, // 24h
    syncIntervalHours: 24,
  };

  async initialize(): Promise<void> {
    addProviderLog(this.id, 'info', 'Provedor iptv-org (TV ao Vivo HLS) inicializado (cache 24h).');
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

  private buildProxyUrl(streamUrl: string, referrer?: string, userAgent?: string): string {
    const qs = new URLSearchParams({ url: streamUrl });
    if (referrer) qs.set('ref', referrer);
    if (userAgent) qs.set('ua', userAgent);
    return `/api/v1/live/proxy?${qs.toString()}`;
  }

  async loadDataset(forceRefresh = false): Promise<IptvDatasetBundle> {
    const cacheKey = 'iptv_org:bundle:v1';
    if (forceRefresh) globalCache.clearByPrefix(cacheKey);

    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const [channelsRaw, streamsRaw, blocklistRaw, guidesRaw, categoriesRaw, countriesRaw] = await Promise.all([
        fetchWithResilience<IptvChannelRaw[]>(this.id, `${IPTV_BASE}/channels.json`, {}, 18000),
        fetchWithResilience<IptvStreamRaw[]>(this.id, `${IPTV_BASE}/streams.json`, {}, 18000),
        fetchWithResilience<IptvBlocklistRaw[]>(this.id, `${IPTV_BASE}/blocklist.json`, {}, 12000).catch(() => [] as IptvBlocklistRaw[]),
        fetchWithResilience<IptvGuideRaw[]>(this.id, `${IPTV_BASE}/guides.json`, {}, 14000).catch(() => [] as IptvGuideRaw[]),
        fetchWithResilience<IptvCategoryRaw[]>(this.id, `${IPTV_BASE}/categories.json`, {}, 10000).catch(() => [] as IptvCategoryRaw[]),
        fetchWithResilience<IptvCountryRaw[]>(this.id, `${IPTV_BASE}/countries.json`, {}, 10000).catch(() => [] as IptvCountryRaw[]),
      ]);

      const blockedSet = new Set((blocklistRaw || []).map((b) => b.channel));
      const countryNames = new Map<string, string>();
      const countryLangs = new Map<string, string[]>();
      for (const c of countriesRaw || []) {
        countryNames.set(c.code.toUpperCase(), c.name);
        if (c.languages?.length) countryLangs.set(c.code.toUpperCase(), c.languages);
      }

      const categoryNames = new Map<string, string>();
      for (const cat of categoriesRaw || []) {
        categoryNames.set(cat.id.toLowerCase(), cat.name);
      }

      const guideByChannel = new Map<string, string>();
      for (const g of guidesRaw || []) {
        if (g.channel && g.url && !guideByChannel.has(g.channel)) {
          guideByChannel.set(g.channel, g.url);
        }
      }

      const channelById = new Map<string, IptvChannelRaw>();
      for (const ch of channelsRaw || []) {
        if (!ch.id || blockedSet.has(ch.id) || ch.is_nsfw) continue;
        channelById.set(ch.id, ch);
      }

      const seenChannel = new Set<string>();
      const liveChannels: LiveChannelItem[] = [];

      for (const st of streamsRaw || []) {
        if (!st.channel || !st.url || blockedSet.has(st.channel) || seenChannel.has(st.channel)) continue;
        const ch = channelById.get(st.channel);
        if (!ch) continue;
        if (!/^https?:\/\//i.test(st.url)) continue;

        seenChannel.add(st.channel);
        const country = (ch.country || 'INT').toUpperCase();
        const labels = Array.isArray(st.labels) ? st.labels.filter(Boolean) : [];
        const lowerLabels = labels.map((l) => l.toLowerCase());
        const isGeoBlocked = lowerLabels.some((l) => l.includes('geo-blocked') || l.includes('geo'));
        const isNot247 = lowerLabels.some((l) => l.includes('not 24/7'));
        const referrer = (st.referrer || st.http_referrer || undefined) || undefined;
        const userAgent = st.user_agent || undefined;
        const languages = ch.languages?.length ? ch.languages : countryLangs.get(country) || [];

        liveChannels.push({
          id: ch.id,
          name: sanitizeText(ch.name, 100),
          country,
          countryName: countryNames.get(country) || country,
          categories: (ch.categories || ['general']).map((c) => c.toLowerCase()),
          languages,
          logo: ch.logo && /^https?:\/\//i.test(ch.logo) ? ch.logo : undefined,
          website: ch.website,
          isNsfw: Boolean(ch.is_nsfw),
          streamUrl: st.url,
          proxiedStreamUrl: this.buildProxyUrl(st.url, referrer, userAgent),
          referrer,
          userAgent,
          quality: st.quality || 'HLS',
          labels,
          isGeoBlocked,
          isNot247,
          epgGuideUrl: guideByChannel.get(ch.id),
        });
      }

      liveChannels.sort((a, b) => {
        if (a.country === 'BR' && b.country !== 'BR') return -1;
        if (b.country === 'BR' && a.country !== 'BR') return 1;
        if (a.isGeoBlocked !== b.isGeoBlocked) return a.isGeoBlocked ? 1 : -1;
        return a.name.localeCompare(b.name);
      });

      const metrics = getProviderMetrics(this.id);
      metrics.catalogCount = liveChannels.length;
      metrics.validSourceCount = liveChannels.length;
      addProviderLog(this.id, 'info', `iptv-org sincronizado: ${liveChannels.length} canais ativos (${blockedSet.size} ocultados pela blocklist).`);

      return {
        channels: liveChannels,
        countryNames,
        categoryNames,
        updatedAt: new Date().toISOString(),
      };
    });
  }

  async getLiveChannels(filters: {
    country?: string;
    category?: string;
    language?: string;
    q?: string;
    limit?: number;
  } = {}): Promise<LiveTvCatalogResponse> {
    if (!this.manifest.enabled) {
      return { channels: [], total: 0, countries: [], categories: [], languages: [], updatedAt: new Date().toISOString() };
    }

    const bundle = await this.loadDataset();
    const countryFilter = (filters.country ?? 'BR').toUpperCase();
    const categoryFilter = (filters.category || '').toLowerCase().trim();
    const langFilter = (filters.language || '').toLowerCase().trim();
    const q = (filters.q || '').toLowerCase().trim();
    const limit = Math.max(12, Math.min(200, filters.limit || 80));

    // Facets across all available channels
    const countryCounts = new Map<string, number>();
    const categoryCounts = new Map<string, number>();
    const langSet = new Set<string>();

    for (const ch of bundle.channels) {
      countryCounts.set(ch.country, (countryCounts.get(ch.country) || 0) + 1);
      for (const l of ch.languages) langSet.add(l);
      if (countryFilter === 'ALL' || ch.country === countryFilter) {
        for (const cat of ch.categories) {
          categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
        }
      }
    }

    const filtered = bundle.channels.filter((ch) => {
      if (countryFilter !== 'ALL' && ch.country !== countryFilter) return false;
      if (categoryFilter && categoryFilter !== 'all' && !ch.categories.includes(categoryFilter)) return false;
      if (langFilter && langFilter !== 'all' && !ch.languages.some((l) => l.toLowerCase() === langFilter)) return false;
      if (q && !ch.name.toLowerCase().includes(q) && !ch.categories.some((c) => c.includes(q))) return false;
      return true;
    });

    const countries = Array.from(countryCounts.entries())
      .map(([code, count]) => ({ code, name: bundle.countryNames.get(code) || code, count }))
      .sort((a, b) => {
        if (a.code === 'BR') return -1;
        if (b.code === 'BR') return 1;
        return b.count - a.count;
      })
      .slice(0, 60);

    const categories = Array.from(categoryCounts.entries())
      .map(([id, count]) => ({ id, name: bundle.categoryNames.get(id) || id, count }))
      .sort((a, b) => b.count - a.count);

    return {
      channels: filtered.slice(0, limit),
      total: filtered.length,
      countries,
      categories,
      languages: Array.from(langSet).sort().slice(0, 40),
      updatedAt: bundle.updatedAt,
    };
  }

  async getNormalizedLive(country = 'BR', limit = 20): Promise<NormalizedTitle[]> {
    const res = await this.getLiveChannels({ country, limit });
    return res.channels.map((ch) => ({
      id: `iptv:${ch.id}`,
      source: this.id,
      type: 'live',
      title: ch.name,
      originalTitle: ch.name,
      overview: `Canal de TV ao Vivo (${ch.countryName || ch.country}) transmitido via HLS público pelo diretório iptv-org.${ch.isGeoBlocked ? ' Aviso: pode ter restrição geográfica (Geo-blocked).' : ''}${ch.isNot247 ? ' Aviso: transmissão não contínua (Not 24/7).' : ''}`,
      poster: ch.logo,
      backdrop: ch.logo,
      logo: ch.logo,
      genres: ch.categories,
      externalIds: { iptv: ch.id },
      streams: [
        {
          url: ch.referrer || ch.userAgent ? ch.proxiedStreamUrl : ch.streamUrl,
          format: 'hls',
          quality: ch.quality || 'HLS Ao Vivo',
          subtitles: [],
          referrer: ch.referrer,
          userAgent: ch.userAgent,
        },
      ],
      labels: ch.labels,
      country: ch.country,
      languages: ch.languages,
      updatedAt: res.updatedAt,
    }));
  }

  async getCatalog(_category = 'BR', limit = 20): Promise<MediaItem[]> {
    const list = await this.getNormalizedLive('BR', limit);
    return list.map((n) =>
      normalizedToMediaItem(n, {
        providerName: this.manifest.name,
        isFree: true,
        hasAds: false,
        territory: n.country || 'BR',
        releaseType: 'broadcast',
      }),
    );
  }

  async healthCheck(): Promise<ProviderHealth> {
    if (!this.manifest.enabled) return buildProviderHealth(this.manifest);
    try {
      await fetchWithResilience(this.id, `${IPTV_BASE}/categories.json`, {}, 8000);
    } catch {
      // recorded
    }
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
