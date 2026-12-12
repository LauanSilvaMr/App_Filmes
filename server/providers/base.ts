import type {
  CalendarEvent,
  EpisodeItem,
  LicenseInfo,
  MediaDetails,
  MediaItem,
  ProviderCapability,
  ProviderHealth,
  ProviderManifest,
  ResolvedSource,
  SeasonItem,
  SubtitleTrack,
  TrailerItem,
} from '../../src/shared/types.ts';
import { getProviderMetrics, isCircuitOpen } from '../lib/cache.ts';

export interface MediaProvider {
  readonly id: string;
  initialize(): Promise<void>;
  getManifest(): ProviderManifest;
  getCapabilities(): ProviderCapability[];
  authenticate?(): Promise<boolean>;
  search?(query: string, limit?: number): Promise<MediaItem[]>;
  discover?(params: { genre?: string; mediaType?: string; limit?: number }): Promise<MediaItem[]>;
  getTrending?(limit?: number): Promise<MediaItem[]>;
  getCatalog?(category?: string, limit?: number): Promise<MediaItem[]>;
  getDetails?(nativeId: string, mediaType?: string): Promise<MediaDetails | null>;
  getSeasons?(nativeId: string): Promise<SeasonItem[]>;
  getEpisodes?(nativeId: string, seasonNumber?: number): Promise<EpisodeItem[]>;
  getStreams?(nativeId: string, mediaTitle?: string, year?: number): Promise<ResolvedSource[]>;
  getSubtitles?(nativeId: string): Promise<SubtitleTrack[]>;
  getTrailers?(nativeId: string): Promise<TrailerItem[]>;
  getCalendar?(): Promise<CalendarEvent[]>;
  validateStream?(url: string): Promise<{ ok: boolean; status: number; contentType?: string; latencyMs: number }>;
  getLicense?(nativeId: string): Promise<LicenseInfo | null>;
  healthCheck(): Promise<ProviderHealth>;
  disconnect(): Promise<void>;
}

export function buildProviderHealth(manifest: ProviderManifest): ProviderHealth {
  const m = getProviderMetrics(manifest.id);
  const avgResponseMs = m.totalRequests > 0 ? Math.round(m.totalResponseMs / m.totalRequests) : 0;
  const errorRate = m.totalRequests > 0 ? Number((m.failedRequests / m.totalRequests).toFixed(3)) : 0;
  const circuitOpen = isCircuitOpen(manifest.id);

  let status: ProviderHealth['status'] = 'online';
  if (!manifest.enabled) {
    status = 'disabled';
  } else if (manifest.requiresKey && !manifest.keyConfigured) {
    status = 'needs_key';
  } else if (circuitOpen || (m.totalRequests >= 3 && errorRate >= 0.75)) {
    status = 'offline';
  } else if (errorRate > 0.25) {
    status = 'degraded';
  }

  return {
    providerId: manifest.id,
    status,
    avgResponseMs,
    errorRate,
    totalRequests: m.totalRequests,
    failedRequests: m.failedRequests,
    catalogCount: m.catalogCount,
    validSourceCount: m.validSourceCount,
    lastSyncAt: m.lastSyncAt,
    lastError: m.lastError,
    circuitOpen,
  };
}

const MEDIA_MIME_PATTERNS = [
  'video/',
  'application/vnd.apple.mpegurl',
  'application/x-mpegurl',
  'audio/mpegurl',
  'application/dash+xml',
  'application/ogg',
];

function isValidMediaMime(ct?: string): boolean {
  if (!ct) return false;
  const lower = ct.toLowerCase();
  if (lower.includes('text/html') || lower.includes('application/json') || lower.includes('text/plain')) {
    return false;
  }
  return MEDIA_MIME_PATTERNS.some((p) => lower.includes(p));
}

export async function defaultValidateStream(
  url: string,
): Promise<{ ok: boolean; status: number; contentType?: string; latencyMs: number; reason?: string }> {
  const start = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 6500);
  try {
    const res = await fetch(url, {
      method: 'HEAD',
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'LuminaPlay/1.2' },
    });
    const ct = res.headers.get('content-type') || undefined;
    const cl = parseInt(res.headers.get('content-length') || '0', 10);

    if (res.ok && isValidMediaMime(ct)) {
      return { ok: true, status: res.status, contentType: ct, latencyMs: Date.now() - start };
    }

    // Never trust a bare HTTP 200 without media MIME: probe first 512 bytes with Range GET
    const probe = await fetch(url, {
      method: 'GET',
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'LuminaPlay/1.2', Range: 'bytes=0-511' },
    });
    const probeCt = probe.headers.get('content-type') || ct;
    if (!probe.ok && probe.status !== 206) {
      return {
        ok: false,
        status: probe.status,
        contentType: probeCt,
        latencyMs: Date.now() - start,
        reason: `HTTP ${probe.status}`,
      };
    }

    const buf = new Uint8Array(await probe.arrayBuffer());
    const headText = new TextDecoder('utf-8', { fatal: false }).decode(buf.slice(0, 180)).trimStart();
    if (/^<!doctype\s+html|^<html|^<head|^<body|^\{[\s"]*(error|message)/i.test(headText)) {
      return {
        ok: false,
        status: probe.status,
        contentType: probeCt,
        latencyMs: Date.now() - start,
        reason: 'Destino retornou HTML/erro em vez de mídia',
      };
    }

    const looksLikeHls = headText.startsWith('#EXTM3U');
    const looksLikeDash = headText.includes('<MPD');
    const looksLikeMp4 = buf.length >= 8 && String.fromCharCode(buf[4], buf[5], buf[6], buf[7]) === 'ftyp';
    const looksLikeWebm = buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    const looksLikeOgg = headText.startsWith('OggS');

    const verified = isValidMediaMime(probeCt) || looksLikeHls || looksLikeDash || looksLikeMp4 || looksLikeWebm || looksLikeOgg || (cl > 50_000 && Boolean(probeCt?.includes('octet-stream')));

    return {
      ok: verified,
      status: probe.status,
      contentType: probeCt,
      latencyMs: Date.now() - start,
      reason: verified ? undefined : 'Cabeçalho de mídia não reconhecido',
    };
  } catch (err: unknown) {
    return {
      ok: false,
      status: 0,
      latencyMs: Date.now() - start,
      reason: err instanceof Error ? err.message : 'Falha na validação do stream',
    };
  } finally {
    clearTimeout(timer);
  }
}
