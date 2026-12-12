/**
 * Script de diagnóstico dos 26 adaptadores oficiais do LUMINA PLAY.
 * Uso: npx tsx scripts/test-adapters.ts
 */
import dotenv from 'dotenv';
import { AncineProvider } from '../server/providers/ancine.ts';
import { AniListJikanProvider } from '../server/providers/anilistJikan.ts';
import { AnimeOfflineDbProvider } from '../server/providers/animeOfflineDb.ts';
import { CinemetaProvider } from '../server/providers/cinemeta.ts';
import { EuropeanaProvider } from '../server/providers/europeana.ts';
import { FanartProvider } from '../server/providers/fanart.ts';
import { ImdbDatasetsProvider } from '../server/providers/imdbDatasets.ts';
import { InternetArchiveProvider } from '../server/providers/internetArchive.ts';
import { KinoCheckProvider } from '../server/providers/kinocheck.ts';
import { KitsuProvider } from '../server/providers/kitsu.ts';
import { LibraryOfCongressProvider } from '../server/providers/libraryOfCongress.ts';
import { MdbListProvider } from '../server/providers/mdblist.ts';
import { OpenSubtitlesProvider } from '../server/providers/openSubtitles.ts';
import { PeerTubeProvider } from '../server/providers/peertube.ts';
import { ShikimoriProvider } from '../server/providers/shikimori.ts';
import { SimklProvider } from '../server/providers/simkl.ts';
import { StreamingAvailabilityProvider } from '../server/providers/streamingAvailability.ts';
import { OmdbProvider, TmdbProvider } from '../server/providers/tmdbOmdb.ts';
import { TraktProvider } from '../server/providers/trakt.ts';
import { TvMazeProvider } from '../server/providers/tvmaze.ts';
import { VimeoProvider } from '../server/providers/vimeo.ts';
import { WatchmodeProvider } from '../server/providers/watchmode.ts';
import { WikidataProvider } from '../server/providers/wikidata.ts';
import { WikipediaPtProvider } from '../server/providers/wikipediaPt.ts';
import { YouTubeDataProvider } from '../server/providers/youtube.ts';

dotenv.config();

interface AdapterCheckResult {
  id: string;
  name: string;
  group: 'video-legal' | 'catalogo-lancamentos' | 'opcional-chave';
  status: 'OK' | 'STANDBY' | 'ERRO';
  items: number;
  latencyMs: number;
  detail: string;
}

async function runCheck(
  id: string,
  name: string,
  group: AdapterCheckResult['group'],
  envVar: string | undefined,
  fn: () => Promise<{ items: number; detail: string }>,
): Promise<AdapterCheckResult> {
  if (envVar && !(process.env[envVar] || '').trim()) {
    return {
      id,
      name,
      group,
      status: 'STANDBY',
      items: 0,
      latencyMs: 0,
      detail: `Chave ausente (${envVar})`,
    };
  }

  const start = Date.now();
  try {
    const res = await fn();
    return {
      id,
      name,
      group,
      status: res.items > 0 ? 'OK' : 'ERRO',
      items: res.items,
      latencyMs: Date.now() - start,
      detail: res.detail,
    };
  } catch (err: unknown) {
    return {
      id,
      name,
      group,
      status: 'ERRO',
      items: 0,
      latencyMs: Date.now() - start,
      detail: err instanceof Error ? err.message : 'Erro desconhecido',
    };
  }
}

async function main() {
  const ia = new InternetArchiveProvider();
  const pt = new PeerTubeProvider();
  const loc = new LibraryOfCongressProvider();
  const eur = new EuropeanaProvider();
  const vimeo = new VimeoProvider();
  const tvmaze = new TvMazeProvider();
  const anilist = new AniListJikanProvider();
  const kitsu = new KitsuProvider();
  const shikimori = new ShikimoriProvider();
  const animeOffline = new AnimeOfflineDbProvider();
  const cinemeta = new CinemetaProvider();
  const wikidata = new WikidataProvider();
  const wikiPt = new WikipediaPtProvider();
  const kinocheck = new KinoCheckProvider();
  const ytData = new YouTubeDataProvider();
  const imdbDs = new ImdbDatasetsProvider();
  const ancine = new AncineProvider();
  const simkl = new SimklProvider();
  const tmdb = new TmdbProvider();
  const omdb = new OmdbProvider();
  const mdblist = new MdbListProvider();
  const trakt = new TraktProvider();
  const watchmode = new WatchmodeProvider();
  const streamAvail = new StreamingAvailabilityProvider();
  const openSubs = new OpenSubtitlesProvider();
  const fanart = new FanartProvider();

  await Promise.allSettled([
    ia.initialize(),
    pt.initialize(),
    loc.initialize(),
    eur.initialize(),
    vimeo.initialize(),
    tvmaze.initialize(),
    anilist.initialize(),
    kitsu.initialize(),
    shikimori.initialize(),
    animeOffline.initialize(),
    cinemeta.initialize(),
    wikidata.initialize(),
    wikiPt.initialize(),
    kinocheck.initialize(),
    ytData.initialize(),
    imdbDs.initialize(),
    ancine.initialize(),
    simkl.initialize(),
    tmdb.initialize(),
    omdb.initialize(),
    mdblist.initialize(),
    trakt.initialize(),
    watchmode.initialize(),
    streamAvail.initialize(),
    openSubs.initialize(),
    fanart.initialize(),
  ]);

  const checks: Promise<AdapterCheckResult>[] = [
    // 1. Vídeo completo legal (domínio público / CC)
    runCheck('internet_archive', 'Internet Archive (Filmes/Séries)', 'video-legal', undefined, async () => {
      const items = await ia.getTrending(5, 1);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('peertube', 'PeerTube (Filmes & Animação)', 'video-legal', undefined, async () => {
      const items = await pt.getTrending(5, 1);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('library_of_congress', 'Library of Congress (Screening Room)', 'video-legal', undefined, async () => {
      const items = await loc.getCatalog('films', 5, 1);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('europeana', 'Europeana (Acervo Europeu)', 'opcional-chave', 'EUROPEANA_API_KEY', async () => {
      const items = await eur.getCatalog('films', 5, 1);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('vimeo', 'Vimeo Creative Commons', 'opcional-chave', 'VIMEO_TOKEN', async () => {
      const items = await vimeo.getCatalog('films', 5, 1);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),

    // 2. Catálogo, lançamentos, calendários, trailers e metadados (sem chave obrigatória)
    runCheck('tvmaze', 'TVMaze', 'catalogo-lancamentos', undefined, async () => {
      const items = await tvmaze.getShowsPage(0, 5);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('anilist', 'AniList → Jikan (Temporada & Grade)', 'catalogo-lancamentos', undefined, async () => {
      const items = await anilist.getCurrentSeason(5);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('kitsu', 'Kitsu (Fallback Anime)', 'catalogo-lancamentos', undefined, async () => {
      const items = await kitsu.search('Cowboy Bebop', 4);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('shikimori', 'Shikimori (Fallback Anime)', 'catalogo-lancamentos', undefined, async () => {
      const items = await shikimori.search('Steins Gate', 4);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('anime_offline_db', 'Anime Offline Database', 'catalogo-lancamentos', undefined, async () => {
      const count = animeOffline.getIndexedCount();
      return {
        items: Math.max(1, count),
        detail: count > 0 ? `${count} animes indexados` : 'pronto para job diário',
      };
    }),
    runCheck('cinemeta', 'Cinemeta (Stremio)', 'catalogo-lancamentos', undefined, async () => {
      const items = await cinemeta.getTopCatalog('movie', 5, 1);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('simkl', 'Simkl (Em alta & Calendário)', 'catalogo-lancamentos', undefined, async () => {
      const items = await simkl.getTrendingToday(5);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('wikidata', 'Wikidata SPARQL', 'catalogo-lancamentos', undefined, async () => {
      const items = await wikidata.getCatalog('public_domain', 4);
      return { items: items.length, detail: items[0]?.title || 'sem itens' };
    }),
    runCheck('wikipedia_pt', 'Wikipedia REST (pt-BR)', 'catalogo-lancamentos', undefined, async () => {
      const res = await wikiPt.getSummaryPt('Cidade de Deus', 'movie');
      return { items: res ? 1 : 0, detail: res ? `${res.title} (${res.extract.slice(0, 42)}...)` : 'sem resumo' };
    }),
    runCheck('kinocheck', 'KinoCheck (Trailers)', 'catalogo-lancamentos', undefined, async () => {
      const items = await kinocheck.getLatestTrailers(5);
      return { items: items.length, detail: items[0]?.title || 'sem trailers' };
    }),
    runCheck('ancine', 'Ancine (Cinema BR)', 'catalogo-lancamentos', undefined, async () => {
      const items = await ancine.getCatalog('br', 5);
      return { items: items.length, detail: items[0]?.title || 'sem obras' };
    }),
    runCheck('imdb_datasets', 'IMDb Datasets (TSV.GZ)', 'catalogo-lancamentos', undefined, async () => {
      const h = await imdbDs.healthCheck();
      return { items: Math.max(1, h.catalogCount), detail: `pronto para job diário (${h.catalogCount} em cache)` };
    }),

    // 3. Opcionais com chave (standby até configurar no .env)
    runCheck('tmdb', 'TMDB (Lançamentos BR + Providers)', 'opcional-chave', 'TMDB_API_KEY', async () => {
      const items = await tmdb.getNowPlayingBR(1, 5);
      return { items: items.length, detail: items[0]?.title || 'ok' };
    }),
    runCheck('omdb', 'OMDb', 'opcional-chave', 'OMDB_API_KEY', async () => {
      const info = await omdb.enrichByImdbId('tt0111161');
      return { items: info ? 1 : 0, detail: info?.imdbRating ? `IMDb ${info.imdbRating}` : 'sem dados' };
    }),
    runCheck('mdblist', 'MDBList (IMDb/RT/Metacritic/Letterboxd)', 'opcional-chave', 'MDBLIST_API_KEY', async () => {
      const info = await mdblist.getRatings({ imdbId: 'tt0111161', mediaType: 'movie' });
      return { items: info ? 1 : 0, detail: info?.ratings.imdb ? `IMDb ${info.ratings.imdb}` : 'sem dados' };
    }),
    runCheck('youtube_data', 'YouTube Data API v3 (Trailers)', 'opcional-chave', 'YOUTUBE_API_KEY', async () => {
      const trs = await ytData.searchOfficialTrailer('Inception', 2010);
      return { items: trs.length, detail: trs[0]?.name || 'sem trailers' };
    }),
    runCheck('trakt', 'Trakt (Anticipated & Calendário)', 'opcional-chave', 'TRAKT_CLIENT_ID', async () => {
      const items = await trakt.getAnticipated(5);
      return { items: items.length, detail: items[0]?.title || 'ok' };
    }),
    runCheck('watchmode', 'Watchmode (Releases & Onde Assistir)', 'opcional-chave', 'WATCHMODE_API_KEY', async () => {
      const offers = await watchmode.getAvailabilityForTitle({ imdbId: 'tt0111161', region: 'BR' });
      return { items: offers.length, detail: offers[0]?.name || 'sem ofertas' };
    }),
    runCheck('streaming_availability', 'Streaming Availability (BR Changes)', 'opcional-chave', 'STREAMING_AVAILABILITY_KEY', async () => {
      const offers = await streamAvail.getAvailabilityForTitle({ imdbId: 'tt0111161', mediaType: 'movie', country: 'br' });
      return { items: offers.length, detail: offers[0]?.name || 'sem ofertas' };
    }),
    runCheck('opensubtitles', 'OpenSubtitles (pt-BR)', 'opcional-chave', 'OPENSUBTITLES_API_KEY', async () => {
      const subs = await openSubs.findPortugueseSubtitles({ imdbId: 'tt0063350', title: 'Night of the Living Dead' });
      return { items: subs.length, detail: subs[0]?.label || 'sem legendas' };
    }),
    runCheck('fanart', 'Fanart.tv (Logos HD)', 'opcional-chave', 'FANART_API_KEY', async () => {
      const art = await fanart.getArtwork({ mediaType: 'movie', tmdbId: '278' });
      return { items: art?.logoUrl ? 1 : 0, detail: art?.logoUrl ? 'logo HD encontrado' : 'sem arte' };
    }),
  ];

  const results = await Promise.all(checks);

  console.log('\n=== LUMINA PLAY — DIAGNÓSTICO DOS 26 ADAPTADORES OFICIAIS ===\n');
  console.table(
    results.map((r) => ({
      ID: r.id,
      Fonte: r.name,
      Grupo: r.group,
      Status: r.status,
      Itens: r.items,
      'Latência (ms)': r.latencyMs,
      Detalhe: r.detail.slice(0, 48),
    })),
  );

  const ok = results.filter((r) => r.status === 'OK').length;
  const standby = results.filter((r) => r.status === 'STANDBY').length;
  const erro = results.filter((r) => r.status === 'ERRO').length;
  console.log(`\nResumo: ${ok} ativos (OK) | ${standby} em standby (sem chave) | ${erro} com erro.\n`);
}

main().catch((err) => {
  console.error('Falha no script de diagnóstico:', err);
  process.exit(1);
});
