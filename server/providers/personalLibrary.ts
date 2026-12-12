import type { MediaItem, ResolvedSource } from '../../src/shared/types.ts';
import { sanitizeText, validateExternalUrl } from '../lib/ssrf.ts';

export interface JellyfinTestResult {
  ok: boolean;
  serverName?: string;
  version?: string;
  libraries?: { id: string; name: string; collectionType?: string }[];
  error?: string;
}

export interface M3uParsedEntry {
  id: string;
  title: string;
  group: string;
  logo?: string;
  url: string;
  format: 'hls' | 'mp4' | 'webm';
}

export async function testJellyfinServer(serverUrl: string, apiKey?: string, userId?: string): Promise<JellyfinTestResult> {
  const check = validateExternalUrl(serverUrl);
  if (!check.valid || !check.url) {
    return { ok: false, error: check.error };
  }

  const base = check.url.origin + check.url.pathname.replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 7000);

  try {
    const infoRes = await fetch(`${base}/System/Info/Public`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!infoRes.ok) {
      return { ok: false, error: `Servidor Jellyfin respondeu HTTP ${infoRes.status}` };
    }
    const info = (await infoRes.json()) as { ServerName?: string; Version?: string };

    let libraries: { id: string; name: string; collectionType?: string }[] = [];
    if (apiKey && userId) {
      const viewsRes = await fetch(`${base}/Users/${encodeURIComponent(userId)}/Views`, {
        signal: controller.signal,
        headers: {
          Accept: 'application/json',
          'X-Emby-Token': apiKey,
        },
      });
      if (viewsRes.ok) {
        const viewsData = (await viewsRes.json()) as { Items?: { Id: string; Name: string; CollectionType?: string }[] };
        libraries = (viewsData.Items || []).map((v) => ({
          id: v.Id,
          name: v.Name,
          collectionType: v.CollectionType,
        }));
      }
    }

    return {
      ok: true,
      serverName: info.ServerName || 'Servidor Jellyfin',
      version: info.Version || 'Desconhecida',
      libraries,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Não foi possível alcançar o servidor Jellyfin.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchJellyfinItems(
  serverUrl: string,
  apiKey: string,
  userId: string,
  parentId?: string,
): Promise<{ items: MediaItem[]; sourcesByMediaId: Record<string, ResolvedSource[]> }> {
  const check = validateExternalUrl(serverUrl);
  if (!check.valid || !check.url) throw new Error(check.error || 'URL inválida');
  const base = check.url.origin + check.url.pathname.replace(/\/+$/, '');

  const params = new URLSearchParams({
    Recursive: 'true',
    IncludeItemTypes: 'Movie,Series',
    Fields: 'Overview,Genres,ProductionYear,RunTimeTicks,CommunityRating',
    Limit: '30',
  });
  if (parentId) params.set('ParentId', parentId);

  const res = await fetch(`${base}/Users/${encodeURIComponent(userId)}/Items?${params.toString()}`, {
    headers: { Accept: 'application/json', 'X-Emby-Token': apiKey },
  });
  if (!res.ok) throw new Error(`Jellyfin HTTP ${res.status}`);

  const data = (await res.json()) as {
    Items?: {
      Id: string;
      Name: string;
      Type: string;
      Overview?: string;
      ProductionYear?: number;
      Genres?: string[];
      CommunityRating?: number;
      RunTimeTicks?: number;
    }[];
  };

  const items: MediaItem[] = [];
  const sourcesByMediaId: Record<string, ResolvedSource[]> = {};

  for (const row of data.Items || []) {
    const id = `jf:${row.Id}`;
    const poster = `${base}/Items/${encodeURIComponent(row.Id)}/Images/Primary?maxHeight=600&api_key=${encodeURIComponent(apiKey)}`;
    const streamUrl = `${base}/Videos/${encodeURIComponent(row.Id)}/stream?static=true&api_key=${encodeURIComponent(apiKey)}`;

    items.push({
      id,
      providerId: 'jellyfin',
      providerName: 'Biblioteca Jellyfin',
      mediaType: row.Type === 'Series' ? 'series' : 'movie',
      title: sanitizeText(row.Name, 160),
      synopsis: sanitizeText(row.Overview || 'Item da sua biblioteca pessoal Jellyfin.', 500),
      year: row.ProductionYear,
      durationMinutes: row.RunTimeTicks ? Math.round(row.RunTimeTicks / 600_000_000) : undefined,
      rating: row.CommunityRating ? Number(row.CommunityRating.toFixed(1)) : undefined,
      ratingSource: row.CommunityRating ? 'Jellyfin' : undefined,
      genres: row.Genres && row.Genres.length > 0 ? row.Genres : ['Biblioteca Pessoal'],
      languages: ['pt-BR'],
      posterUrl: poster,
      backdropUrl: poster,
      thumbnailUrl: poster,
      qualityLabel: 'Direct Play',
      hasAds: false,
      isFree: true,
      isPlayable: row.Type === 'Movie',
      availability: 'personal_library',
      externalIds: { jellyfinId: row.Id },
      provenance: ['Biblioteca Pessoal Jellyfin'],
    });

    if (row.Type === 'Movie') {
      sourcesByMediaId[id] = [
        {
          id: `jf-src-${row.Id}`,
          providerId: 'jellyfin',
          providerName: 'Jellyfin (Direct Play)',
          editionName: 'Arquivo Original da Biblioteca Pessoal',
          playbackType: 'personal',
          variants: [
            {
              url: streamUrl,
              resolution: 1080,
              label: 'Original (Direct Play)',
              format: 'mp4',
              codec: 'Direct Play',
            },
          ],
          bestResolution: 1080,
          format: 'mp4',
          codec: 'Direct Play',
          language: 'pt-BR',
          dubbed: false,
          subtitled: true,
          subtitles: [],
          audioTracks: [{ id: 'orig', label: 'Faixa Original', language: 'pt-BR' }],
          estimatedSpeedMs: 80,
          stabilityScore: 99,
          allowsDownload: true,
          hasAds: false,
          origin: 'personal_library',
          license: {
            name: 'Acervo Pessoal Privado',
            allowsDirectPlay: true,
            allowsDownload: true,
            hasAds: false,
            verified: true,
          },
          indicators: ['personal_library', 'direct_play', 'recommended'],
          score: { total: 98, stability: 25, quality: 20, language: 19, speed: 15, subtitles: 9, compatibility: 10 },
          validatedAt: new Date().toISOString(),
        },
      ];
    }
  }

  return { items, sourcesByMediaId };
}

export function parseM3uPlaylist(content: string): M3uParsedEntry[] {
  const lines = content.split(/\r?\n/).map((l) => l.trim());
  const entries: M3uParsedEntry[] = [];
  let pendingTitle = '';
  let pendingGroup = 'Playlist Pessoal';
  let pendingLogo: string | undefined;

  for (const line of lines) {
    if (!line) continue;
    if (line.startsWith('#EXTINF:')) {
      const groupMatch = line.match(/group-title="([^"]+)"/i);
      const logoMatch = line.match(/tvg-logo="([^"]+)"/i);
      const commaIdx = line.lastIndexOf(',');
      pendingTitle = commaIdx >= 0 ? sanitizeText(line.slice(commaIdx + 1), 140) : 'Item da Playlist';
      pendingGroup = groupMatch ? sanitizeText(groupMatch[1], 60) : 'Playlist Pessoal';
      pendingLogo = logoMatch && /^https?:\/\//i.test(logoMatch[1]) ? logoMatch[1] : undefined;
    } else if (!line.startsWith('#')) {
      const check = validateExternalUrl(line);
      if (check.valid && check.url) {
        const lower = check.url.pathname.toLowerCase();
        const format: 'hls' | 'mp4' | 'webm' = lower.endsWith('.m3u8') ? 'hls' : lower.endsWith('.webm') ? 'webm' : 'mp4';
        entries.push({
          id: `m3u:${entries.length + 1}`,
          title: pendingTitle || `Stream ${entries.length + 1}`,
          group: pendingGroup,
          logo: pendingLogo,
          url: check.url.toString(),
          format,
        });
      }
      pendingTitle = '';
      pendingLogo = undefined;
    }
    if (entries.length >= 100) break;
  }

  return entries;
}
