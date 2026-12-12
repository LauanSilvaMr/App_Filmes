import type {
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  SubtitleTrack,
} from '../../src/shared/types.ts';
import { addProviderLog, fetchWithResilience, globalCache, SOURCE_TTL_SECONDS } from '../lib/cache.ts';
import { buildProviderHealth, type MediaProvider } from './base.ts';

interface OpenSubtitlesSearchResponse {
  data?: {
    id: string;
    attributes?: {
      language?: string;
      release?: string;
      download_count?: number;
      files?: { file_id: number; file_name?: string }[];
    };
  }[];
}

interface OpenSubtitlesDownloadResponse {
  link?: string;
  file_name?: string;
}

export class OpenSubtitlesProvider implements MediaProvider {
  public readonly id = 'opensubtitles';
  private manifest: ProviderManifest = {
    id: 'opensubtitles',
    name: 'OpenSubtitles (Legendas pt-BR)',
    description: 'Busca automática de legendas em português (pt-BR) sob demanda para filmes do Internet Archive, NASA e Library of Congress sem legenda. Ativa com OPENSUBTITLES_API_KEY.',
    version: '1.0.0',
    officialUrl: 'https://www.opensubtitles.com',
    docsUrl: 'https://opensubtitles.stoplight.io/docs/opensubtitles-api/',
    categories: ['subtitle'],
    capabilities: ['subtitles'],
    authType: 'api_key',
    requiresKey: true,
    keyConfigured: Boolean(process.env.OPENSUBTITLES_API_KEY),
    rateLimitPerMinute: 30,
    countries: ['BR', 'GLOBAL'],
    languages: ['pt-BR', 'pt-PT'],
    mediaTypes: ['movie', 'series', 'documentary'],
    supportsDownload: false,
    supportsDirectPlay: false,
    supportsEmbed: false,
    hasAds: false,
    license: 'OpenSubtitles REST API v1',
    attributionRequired: 'Legendas em português fornecidas por OpenSubtitles.com',
    priority: 78,
    enabled: true,
    cacheTtlSeconds: SOURCE_TTL_SECONDS.opensubtitles, // 24h
    syncIntervalHours: 24,
  };

  private getApiKey(): string {
    return (process.env.OPENSUBTITLES_API_KEY || '').trim();
  }

  async initialize(): Promise<void> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    addProviderLog(
      this.id,
      'info',
      this.manifest.keyConfigured
        ? 'OpenSubtitles ativo para legendas pt-BR sob demanda.'
        : 'OpenSubtitles em standby (defina OPENSUBTITLES_API_KEY no servidor para legendas pt-BR).',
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

  async findPortugueseSubtitles(params: {
    imdbId?: string;
    title: string;
    year?: number;
  }): Promise<SubtitleTrack[]> {
    const apiKey = this.getApiKey();
    if (!this.manifest.enabled || !apiKey || !params.title.trim()) return [];

    const cacheKey = `opensub:ptbr:${params.imdbId || params.title.toLowerCase()}:${params.year || ''}`;
    return globalCache.getOrSetSWR(cacheKey, this.manifest.cacheTtlSeconds, async () => {
      const qs = new URLSearchParams({ languages: 'pt-br,pt-pt', order_by: 'download_count', order_direction: 'desc' });
      if (params.imdbId) qs.set('imdb_id', params.imdbId.replace(/^tt/i, ''));
      else qs.set('query', params.title.trim());
      if (params.year) qs.set('year', String(params.year));

      const headers = {
        'Api-Key': apiKey,
        'User-Agent': 'LuminaPlay v2.0',
        Accept: 'application/json',
      };

      const searchRes = await fetchWithResilience<OpenSubtitlesSearchResponse>(
        this.id,
        `https://api.opensubtitles.com/api/v1/subtitles?${qs.toString()}`,
        { headers },
      );

      const topFile = searchRes.data?.[0]?.attributes?.files?.[0];
      if (!topFile?.file_id) return [];

      const dlRes = await fetchWithResilience<OpenSubtitlesDownloadResponse>(
        this.id,
        'https://api.opensubtitles.com/api/v1/download',
        {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ file_id: topFile.file_id, sub_format: 'webvtt' }),
        },
      );

      if (!dlRes.link) return [];
      const isVtt = dlRes.file_name?.toLowerCase().endsWith('.vtt') || dlRes.link.toLowerCase().includes('vtt');
      return [
        {
          id: `osub-ptbr-${topFile.file_id}`,
          label: 'Português (BR · OpenSubtitles)',
          language: 'pt-BR',
          format: isVtt ? 'vtt' : 'srt',
          url: dlRes.link,
          providerId: this.id,
        },
      ];
    });
  }

  async healthCheck(): Promise<ProviderHealth> {
    this.manifest.keyConfigured = Boolean(this.getApiKey());
    return buildProviderHealth(this.manifest);
  }

  async disconnect(): Promise<void> {}
}
