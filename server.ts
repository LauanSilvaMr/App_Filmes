import compression from 'compression';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import express from 'express';
import { z } from 'zod';
import { validateExternalUrl } from './server/lib/ssrf.ts';
import { openApiSpec, renderSwaggerHtml } from './server/openapi.ts';
import { DEFAULT_SOURCE_WEIGHTS, providerEngine } from './server/providers/engine.ts';
import { fetchJellyfinItems, parseM3uPlaylist, testJellyfinServer } from './server/providers/personalLibrary.ts';
import {
  attachWatchPartyWebSocket,
  createWatchPartyRoom,
  getActiveWatchRoomsCount,
  getWatchPartyRoom,
} from './server/watchParty.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
function resolvePort(): number {
  const portFlagIdx = process.argv.indexOf('--port');
  if (portFlagIdx !== -1 && process.argv[portFlagIdx + 1]) {
    const cliPort = Number(process.argv[portFlagIdx + 1]);
    if (Number.isFinite(cliPort) && cliPort > 0) return cliPort;
  }
  return Number(process.env.PORT || 3000);
}

const PORT = resolvePort();
const isProduction = process.env.NODE_ENV === 'production';

// Simple per-IP sliding window rate limiter for API routes
const rateBucket = new Map<string, { count: number; resetAt: number }>();
function rateLimit(maxPerMin = 120): express.RequestHandler {
  return (req, res, next) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();
    const record = rateBucket.get(ip);
    if (!record || now > record.resetAt) {
      rateBucket.set(ip, { count: 1, resetAt: now + 60_000 });
      next();
      return;
    }
    record.count++;
    if (record.count > maxPerMin) {
      res.status(429).json({ error: 'Limite de requisições temporariamente excedido. Tente novamente em instantes.' });
      return;
    }
    next();
  };
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '1mb' }));

  // Request ID + telemetry + baseline security headers (compatible with AI Studio iframe)
  app.use((req, res, next) => {
    const reqId = crypto.randomBytes(6).toString('hex');
    res.setHeader('X-Request-Id', reqId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');

    const start = Date.now();
    res.on('finish', () => {
      if (req.path.startsWith('/api/v1')) {
        providerEngine.recordApiRequest(Date.now() - start, res.statusCode >= 500);
      }
    });
    next();
  });

  // Initialize Provider Engine without blocking HTTP server startup
  void providerEngine.initializeAll().catch((err) => {
    console.error('Non-fatal provider initialization warning:', err);
  });

  const api = express.Router();
  api.use(compression());
  api.use(rateLimit(160));

  // Health & OpenAPI Docs
  api.get('/health', (_req, res) => {
    const mem = process.memoryUsage();
    res.json({
      status: 'ok',
      service: 'lumina-play-api',
      version: '2.0.0',
      uptimeSeconds: Math.round(process.uptime()),
      memoryRssMb: Math.round(mem.rss / 1024 / 1024),
      timestamp: new Date().toISOString(),
    });
  });

  api.get('/health/sources', (_req, res) => {
    res.json(providerEngine.getSourcesHealth());
  });

  // Live TV (iptv-org HLS catalog filtered by country/category/language, default BR)
  api.get('/live', async (req, res) => {
    try {
      const country = typeof req.query.country === 'string' && req.query.country.trim() ? req.query.country.trim().toUpperCase().slice(0, 6) : 'BR';
      const category = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 40) : undefined;
      const language = typeof req.query.language === 'string' ? req.query.language.trim().slice(0, 16) : undefined;
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 80) : undefined;
      const limit = req.query.limit ? Number(req.query.limit) : 80;
      const data = await providerEngine.getLiveChannels({
        country,
        category,
        language,
        q,
        limit: Number.isFinite(limit) ? limit : 80,
      });
      res.json(data);
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Erro ao carregar canais ao vivo.' });
    }
  });

  // Safe HLS Header Proxy for iptv-org streams requiring Referer / User-Agent (strictly SSRF-guarded)
  api.get('/live/proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const ref = typeof req.query.ref === 'string' ? req.query.ref.slice(0, 300) : undefined;
    const ua = typeof req.query.ua === 'string' ? req.query.ua.slice(0, 200) : undefined;

    const ssrf = validateExternalUrl(rawUrl);
    if (!ssrf.valid || !ssrf.url) {
      res.status(400).send('URL de transmissão inválida ou bloqueada.');
      return;
    }

    const headers: Record<string, string> = {
      'User-Agent': ua || 'LuminaPlay/2.0 (Live HLS Player)',
    };
    if (ref) {
      const refCheck = validateExternalUrl(ref);
      if (refCheck.valid && refCheck.url) {
        headers.Referer = refCheck.url.toString();
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const upstream = await fetch(ssrf.url.toString(), {
        headers,
        redirect: 'follow',
        signal: controller.signal,
      });
      if (!upstream.ok) {
        res.status(upstream.status).send('Stream ao vivo indisponível no momento.');
        return;
      }

      const ct = (upstream.headers.get('content-type') || '').toLowerCase();
      const isPlaylist =
        ct.includes('mpegurl') ||
        ssrf.url.pathname.toLowerCase().endsWith('.m3u8') ||
        ssrf.url.pathname.toLowerCase().endsWith('.m3u');

      if (isPlaylist) {
        const text = await upstream.text();
        const base = new URL(upstream.url || ssrf.url.toString());
        const rewritten = text
          .split(/\r?\n/)
          .map((line) => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) {
              return line.replace(/URI="([^"]+)"/gi, (_m, uri: string) => {
                try {
                  const abs = new URL(uri, base).toString();
                  const qs = new URLSearchParams({ url: abs });
                  if (ref) qs.set('ref', ref);
                  if (ua) qs.set('ua', ua);
                  return `URI="/api/v1/live/proxy?${qs.toString()}"`;
                } catch {
                  return `URI="${uri}"`;
                }
              });
            }
            try {
              const abs = new URL(trimmed, base).toString();
              const qs = new URLSearchParams({ url: abs });
              if (ref) qs.set('ref', ref);
              if (ua) qs.set('ua', ua);
              return `/api/v1/live/proxy?${qs.toString()}`;
            } catch {
              return line;
            }
          })
          .join('\n');

        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
        res.send(rewritten);
        return;
      }

      const buf = Buffer.from(await upstream.arrayBuffer());
      res.setHeader('Content-Type', upstream.headers.get('content-type') || 'video/mp2t');
      res.send(buf);
    } catch {
      res.status(502).send('Falha ao conectar ao canal ao vivo.');
    } finally {
      clearTimeout(timer);
    }
  });

  api.get('/docs/openapi.json', (_req, res) => {
    res.json(openApiSpec);
  });

  api.get('/docs', (_req, res) => {
    res.type('html').send(renderSwaggerHtml());
  });

  // Home feed
  api.get('/home', async (req, res) => {
    try {
      const adFreeOnly = req.query.adFreeOnly === 'true';
      const region = typeof req.query.region === 'string' ? req.query.region.toUpperCase().slice(0, 6) : 'BR';
      const rawWin = Number(req.query.windowDays);
      const windowDays: 7 | 30 | 90 = rawWin === 7 || rawWin === 30 || rawWin === 90 ? rawWin : 90;
      const data = await providerEngine.getHomeFeed(adFreeOnly, region, windowDays);
      res.json(data);
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao montar tela inicial.' });
    }
  });

  // Paginated section ("Ver todos")
  api.get('/sections/:sectionId', async (req, res) => {
    try {
      const page = Number(req.query.page) || 1;
      const limit = Number(req.query.limit) || 24;
      const adFreeOnly = req.query.adFreeOnly === 'true';
      const region = typeof req.query.region === 'string' ? req.query.region.toUpperCase().slice(0, 6) : 'BR';
      const rawWin = Number(req.query.windowDays);
      const windowDays: 7 | 30 | 90 = rawWin === 7 || rawWin === 30 || rawWin === 90 ? rawWin : 90;
      const data = await providerEngine.getSectionPage(req.params.sectionId, page, limit, adFreeOnly, region, windowDays);
      res.json(data);
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao carregar seção.' });
    }
  });

  // Incremental paginated catalog sync
  const syncCatalogSchema = z.object({
    providerId: z.string().max(64).optional(),
    pages: z.number().int().min(1).max(3).optional(),
    resetToPage: z.number().int().min(1).max(15).optional(),
  });
  api.post('/catalog/sync', async (req, res) => {
    const parsed = syncCatalogSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Parâmetros de sincronização inválidos.' });
      return;
    }
    try {
      const report = await providerEngine.syncIncremental(
        parsed.data.providerId,
        parsed.data.pages || 1,
        parsed.data.resetToPage,
      );
      res.json({ ok: true, report, overview: providerEngine.getAdminOverview(getActiveWatchRoomsCount()) });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao sincronizar catálogo.' });
    }
  });

  // Category catalog
  api.get('/catalog/:category', async (req, res) => {
    try {
      const cat = req.params.category;
      if (!['movies', 'series', 'animes', 'documentaries', 'playable'].includes(cat)) {
        res.status(400).json({ error: 'Categoria inválida.' });
        return;
      }
      const subfilter = typeof req.query.sub === 'string' ? req.query.sub : undefined;
      const items = await providerEngine.getCategoryCatalog(
        cat as 'movies' | 'series' | 'animes' | 'documentaries' | 'playable',
        subfilter,
      );
      res.json({ items, total: items.length });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao carregar catálogo.' });
    }
  });

  // Instant search autocomplete suggestions
  api.get('/search/suggest', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const mode = req.query.mode === 'watch_now' ? 'watch_now' : 'full_catalog';
      const suggestions = await providerEngine.getSearchSuggestions(q, mode);
      res.json({ suggestions });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro nas sugestões.' });
    }
  });

  // Advanced Search
  api.get('/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const mediaType = typeof req.query.mediaType === 'string' ? req.query.mediaType : 'all';
      const genre = typeof req.query.genre === 'string' ? req.query.genre : undefined;
      const language = typeof req.query.language === 'string' ? req.query.language : undefined;
      const region = typeof req.query.region === 'string' ? req.query.region.toUpperCase().slice(0, 6) : 'BR';
      const mode = req.query.mode === 'watch_now' ? 'watch_now' : 'full_catalog';
      const providerId = typeof req.query.providerId === 'string' ? req.query.providerId : undefined;
      const yearFrom = req.query.yearFrom ? Number(req.query.yearFrom) : undefined;
      const yearTo = req.query.yearTo ? Number(req.query.yearTo) : undefined;
      const minRating = req.query.minRating ? Number(req.query.minRating) : undefined;
      const maxDuration = req.query.maxDuration ? Number(req.query.maxDuration) : undefined;
      const rawWin = Number(req.query.releaseWindowDays);
      const releaseWindowDays: 7 | 30 | 90 | undefined =
        rawWin === 7 || rawWin === 30 || rawWin === 90 ? rawWin : undefined;
      const page = req.query.page ? Number(req.query.page) : 1;
      const limit = req.query.limit ? Number(req.query.limit) : 36;

      const result = await providerEngine.search({
        query: q,
        mediaType: ['movie', 'series', 'anime', 'documentary', 'short', 'all'].includes(mediaType)
          ? (mediaType as 'movie' | 'series' | 'anime' | 'documentary' | 'short' | 'all')
          : 'all',
        genre,
        language,
        region,
        mode,
        releaseWindowDays,
        providerId,
        yearFrom: Number.isFinite(yearFrom) ? yearFrom : undefined,
        yearTo: Number.isFinite(yearTo) ? yearTo : undefined,
        minRating: Number.isFinite(minRating) ? minRating : undefined,
        maxDuration: Number.isFinite(maxDuration) ? maxDuration : undefined,
        freeOnly: req.query.freeOnly === 'true',
        adFreeOnly: req.query.adFreeOnly === 'true',
        playableOnly: req.query.playableOnly === 'true',
        page: Number.isFinite(page) ? page : 1,
        limit: Number.isFinite(limit) ? limit : 36,
      });
      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro na busca.' });
    }
  });

  // Media Details + Source Resolver
  api.get('/media/:id', async (req, res) => {
    try {
      const id = decodeURIComponent(req.params.id);
      const preferredLang = typeof req.query.lang === 'string' ? req.query.lang : 'pt-BR';
      const weights = {
        stability: Number(req.query.wStability) || DEFAULT_SOURCE_WEIGHTS.stability,
        quality: Number(req.query.wQuality) || DEFAULT_SOURCE_WEIGHTS.quality,
        language: Number(req.query.wLanguage) || DEFAULT_SOURCE_WEIGHTS.language,
        speed: Number(req.query.wSpeed) || DEFAULT_SOURCE_WEIGHTS.speed,
        subtitles: Number(req.query.wSubtitles) || DEFAULT_SOURCE_WEIGHTS.subtitles,
        compatibility: Number(req.query.wCompatibility) || DEFAULT_SOURCE_WEIGHTS.compatibility,
      };
      const details = await providerEngine.getMediaDetails(id, weights, preferredLang);
      if (!details) {
        res.status(404).json({ error: 'Conteúdo não encontrado ou restrito para exibição.' });
        return;
      }
      res.json(details);
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao resolver detalhes da mídia.' });
    }
  });

  // Validate stream URL (with strict SSRF protection)
  const validateStreamSchema = z.object({
    url: z.string().min(8).max(1024),
  });
  api.post('/sources/validate', async (req, res) => {
    const parsed = validateStreamSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'URL inválida para validação.' });
      return;
    }
    const ssrf = validateExternalUrl(parsed.data.url);
    if (!ssrf.valid) {
      res.status(400).json({ ok: false, error: ssrf.error });
      return;
    }
    const result = await providerEngine.validateStreamUrl(ssrf.url!.toString());
    res.json(result);
  });

  // Safe Subtitle Proxy (converts SRT to WebVTT on the fly for browser <track> compatibility, strictly SSRF guarded)
  api.get('/subtitles/proxy', async (req, res) => {
    const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
    const ssrf = validateExternalUrl(rawUrl);
    if (!ssrf.valid || !ssrf.url) {
      res.status(400).send('URL de legenda inválida.');
      return;
    }
    const host = ssrf.url.hostname.toLowerCase();
    const allowedHosts = [
      'archive.org',
      'images-assets.nasa.gov',
      'loc.gov',
      'framatube.org',
      'tilvids.com',
      'spectra.video',
      'commons.wikimedia.org',
      'opensubtitles.com',
      'opensubtitles.org',
    ];
    const isAllowed = allowedHosts.some((h) => host === h || host.endsWith(`.${h}`));
    if (!isAllowed) {
      res.status(403).send('Host de legenda não autorizado.');
      return;
    }
    try {
      const upstream = await fetch(ssrf.url.toString(), { headers: { 'User-Agent': 'LuminaPlay/1.0' } });
      if (!upstream.ok) {
        res.status(502).send('Legenda indisponível.');
        return;
      }
      let text = await upstream.text();
      if (!text.trim().startsWith('WEBVTT')) {
        // Convert SRT timestamps (00:00:01,500) to WebVTT (00:00:01.500)
        text = 'WEBVTT\n\n' + text.replace(/\r+/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
      }
      res.setHeader('Content-Type', 'text/vtt; charset=utf-8');
      res.send(text);
    } catch {
      res.status(502).send('Falha ao carregar legenda.');
    }
  });

  // Calendar
  api.get('/calendar', async (_req, res) => {
    try {
      const events = await providerEngine.getCalendar();
      res.json({ events });
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao carregar calendário.' });
    }
  });

  // Local Intelligent Recommendations ("Surpreenda-me")
  const recSchema = z.object({
    mood: z.enum(['relax', 'thrill', 'think', 'laugh', 'epic', 'classic', 'space']).optional(),
    maxMinutes: z.number().min(5).max(300).optional(),
    genre: z.string().max(48).optional(),
    company: z.enum(['solo', 'couple', 'family', 'friends']).optional(),
    mediaType: z.enum(['movie', 'series', 'anime', 'documentary', 'short', 'all']).optional(),
    watchedGenres: z.array(z.string().max(40)).max(20).optional(),
    watchedIds: z.array(z.string().max(160)).max(100).optional(),
    playableOnly: z.boolean().optional(),
  });
  api.post('/recommendations', async (req, res) => {
    const parsed = recSchema.safeParse(req.body || {});
    if (!parsed.success) {
      res.status(400).json({ error: 'Parâmetros de recomendação inválidos.' });
      return;
    }
    try {
      const result = await providerEngine.getRecommendations(parsed.data);
      res.json(result);
    } catch (err: unknown) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao gerar recomendações.' });
    }
  });

  // Providers Hub
  api.get('/providers', (_req, res) => {
    res.json({ providers: providerEngine.getProvidersSummary() });
  });

  api.post('/providers/:id/test', async (req, res) => {
    const summary = await providerEngine.testProvider(req.params.id);
    if (!summary) {
      res.status(404).json({ error: 'Provedor não encontrado.' });
      return;
    }
    res.json({ provider: summary });
  });

  const providerPatchSchema = z.object({
    enabled: z.boolean().optional(),
    priority: z.number().min(1).max(100).optional(),
    syncIntervalHours: z.number().min(1).max(168).optional(),
  });
  api.patch('/providers/:id', (req, res) => {
    const parsed = providerPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Configuração de provedor inválida.' });
      return;
    }
    const updated = providerEngine.updateProviderConfig(req.params.id, parsed.data);
    if (!updated) {
      res.status(404).json({ error: 'Provedor não encontrado.' });
      return;
    }
    res.json({ provider: updated });
  });

  api.post('/providers/:id/clear-cache', (req, res) => {
    const removed = providerEngine.clearProviderCache(req.params.id);
    res.json({ ok: true, removed });
  });

  // Personal Libraries (Jellyfin & M3U — strictly SSRF validated)
  const jellyfinTestSchema = z.object({
    serverUrl: z.string().min(8).max(512),
    apiKey: z.string().max(256).optional(),
    userId: z.string().max(128).optional(),
  });
  api.post('/libraries/jellyfin/test', async (req, res) => {
    const parsed = jellyfinTestSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, error: 'Informe uma URL de servidor Jellyfin válida.' });
      return;
    }
    const result = await testJellyfinServer(parsed.data.serverUrl, parsed.data.apiKey, parsed.data.userId);
    res.json(result);
  });

  const jellyfinItemsSchema = z.object({
    serverUrl: z.string().min(8).max(512),
    apiKey: z.string().min(4).max(256),
    userId: z.string().min(1).max(128),
    parentId: z.string().max(128).optional(),
  });
  api.post('/libraries/jellyfin/items', async (req, res) => {
    const parsed = jellyfinItemsSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Credenciais Jellyfin incompletas.' });
      return;
    }
    try {
      const result = await fetchJellyfinItems(
        parsed.data.serverUrl,
        parsed.data.apiKey,
        parsed.data.userId,
        parsed.data.parentId,
      );
      res.json(result);
    } catch (err: unknown) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Erro ao consultar biblioteca Jellyfin.' });
    }
  });

  const m3uSchema = z.object({
    content: z.string().min(10).max(200_000),
  });
  api.post('/libraries/m3u/parse', (req, res) => {
    const parsed = m3uSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Conteúdo M3U/M3U8 inválido.' });
      return;
    }
    const entries = parseM3uPlaylist(parsed.data.content);
    res.json({ entries, total: entries.length });
  });

  // Watch Party REST endpoints
  const createRoomSchema = z.object({
    mediaId: z.string().min(2).max(160),
    mediaTitle: z.string().min(1).max(160),
    hostName: z.string().min(1).max(40),
  });
  api.post('/watch-party/rooms', (req, res) => {
    const parsed = createRoomSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Dados da sala inválidos.' });
      return;
    }
    const created = createWatchPartyRoom(parsed.data.mediaId, parsed.data.mediaTitle, parsed.data.hostName);
    res.status(201).json(created);
  });

  api.get('/watch-party/rooms/:code', (req, res) => {
    const state = getWatchPartyRoom(req.params.code);
    if (!state) {
      res.status(404).json({ error: 'Sala não encontrada.' });
      return;
    }
    res.json({ state });
  });

  // Admin overview & job execution
  api.get('/admin/overview', (_req, res) => {
    res.json(providerEngine.getAdminOverview(getActiveWatchRoomsCount()));
  });

  api.post('/admin/jobs/:jobId/run', async (req, res) => {
    await providerEngine.runScheduledSync(req.params.jobId);
    res.json({ ok: true, overview: providerEngine.getAdminOverview(getActiveWatchRoomsCount()) });
  });

  api.post('/jobs/run', async (req, res) => {
    const jobId = typeof req.body?.jobId === 'string' ? req.body.jobId : 'hourly_trends_calendar';
    await providerEngine.runScheduledSync(jobId);
    res.json({ ok: true, jobId, sources: providerEngine.getSourcesHealth() });
  });

  // Expose top-level /api/health/sources directly as specified
  app.get('/api/health/sources', (_req, res) => {
    res.json(providerEngine.getSourcesHealth());
  });

  app.use('/api/v1', api);

  const server = http.createServer(app);
  attachWatchPartyWebSocket(server);

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const disableHmr = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        allowedHosts: true,
        hmr: !disableHmr,
        watch: disableHmr ? null : {},
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(compression());
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`LUMINA PLAY server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
