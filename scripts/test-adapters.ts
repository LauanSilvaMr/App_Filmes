import 'dotenv/config';
import { InternetArchiveProvider } from '../server/providers/internetArchive.ts';
import { PeerTubeProvider } from '../server/providers/peertube.ts';
import { NasaProvider } from '../server/providers/nasa.ts';
import { WikimediaCommonsProvider } from '../server/providers/wikimedia.ts';
import { TvMazeProvider } from '../server/providers/tvmaze.ts';
import { AniListJikanProvider } from '../server/providers/anilistJikan.ts';
import { TmdbProvider, OmdbProvider } from '../server/providers/tmdbOmdb.ts';
import { LibraryOfCongressProvider } from '../server/providers/libraryOfCongress.ts';
import { IptvOrgProvider } from '../server/providers/iptvOrg.ts';
import { DailymotionProvider } from '../server/providers/dailymotion.ts';
import { KitsuProvider } from '../server/providers/kitsu.ts';
import { ShikimoriProvider } from '../server/providers/shikimori.ts';
import { CinemetaProvider } from '../server/providers/cinemeta.ts';
import { WikidataProvider } from '../server/providers/wikidata.ts';
import { KinoCheckProvider } from '../server/providers/kinocheck.ts';
import { ImdbDatasetsProvider } from '../server/providers/imdbDatasets.ts';
import { AncineProvider } from '../server/providers/ancine.ts';
import { TraktProvider } from '../server/providers/trakt.ts';
import { WatchmodeProvider } from '../server/providers/watchmode.ts';
import { StreamingAvailabilityProvider } from '../server/providers/streamingAvailability.ts';
import { OpenSubtitlesProvider } from '../server/providers/openSubtitles.ts';
import { FanartProvider } from '../server/providers/fanart.ts';

interface AdapterCheckResult {
  id: string;
  name: string;
  group: 'existente' | 'novo-gratuito' | 'opcional-standby';
  status: 'ACTIVE' | 'STANDBY' | 'ERROR';
  latencyMs: number;
  items: number;
  sample: string;
  envVar?: string;
}

async function runCheck(
  id: string,
  name: string,
  group: AdapterCheckResult['group'],
  envVar: string | undefined,
  fn: () => Promise<{ items: number; sample?: string; standby?: boolean }>,
): Promise<AdapterCheckResult> {
  const started = Date.now();
  try {
    const res = await fn();
    const latencyMs = Date.now() - started;
    if (res.standby) {
      return {
        id,
        name,
        group,
        status: 'STANDBY',
        latencyMs,
        items: 0,
        sample: `Aguardando ${envVar}`,
        envVar,
      };
    }
    return {
      id,
      name,
      group,
      status: res.items > 0 ? 'ACTIVE' : 'ERROR',
      latencyMs,
      items: res.items,
      sample: res.sample || (res.items === 0 ? '0 itens retornados' : 'OK'),
      envVar,
    };
  } catch (err: unknown) {
    return {
      id,
      name,
      group,
      status: 'ERROR',
      latencyMs: Date.now() - started,
      items: 0,
      sample: err instanceof Error ? err.message.slice(0, 72) : 'Erro desconhecido',
      envVar,
    };
  }
}

async function main() {
  console.log('\n=== LUMINA PLAY · Teste Rápido de Todos os Adaptadores ===\n');

  const ia = new InternetArchiveProvider();
  const pt = new PeerTubeProvider();
  const nasa = new NasaProvider();
  const wiki = new WikimediaCommonsProvider();
  const tvmaze = new TvMazeProvider();
  const anilist = new AniListJikanProvider();
  const tmdb = new TmdbProvider();
  const omdb = new OmdbProvider();

  const loc = new LibraryOfCongressProvider();
  const iptv = new IptvOrgProvider();
  const dm = new DailymotionProvider();
  const kitsu = new KitsuProvider();
  const shiki = new ShikimoriProvider();
  const cinemeta = new CinemetaProvider();
  const wikidata = new WikidataProvider();
  const kinocheck = new KinoCheckProvider();
  const imdbDatasets = new ImdbDatasetsProvider();
  const ancine = new AncineProvider();

  const trakt = new TraktProvider();
  const watchmode = new WatchmodeProvider();
  const streamingAvail = new StreamingAvailabilityProvider();
  const openSubtitles = new OpenSubtitlesProvider();
  const fanart = new FanartProvider();

  const checks: Promise<AdapterCheckResult>[] = [
    // Existentes
    runCheck('internet_archive', 'Internet Archive', 'existente', undefined, async () => {
      const items = await ia.getCatalog('movies', 5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('peertube', 'PeerTube', 'existente', undefined, async () => {
      const items = await pt.getCatalog('trending', 5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('nasa', 'NASA Media', 'existente', undefined, async () => {
      const items = await nasa.getCatalog('featured', 5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('wikimedia_commons', 'Wikimedia Commons', 'existente', undefined, async () => {
      const items = await wiki.getCatalog('films', 5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('tvmaze', 'TVMaze', 'existente', undefined, async () => {
      const items = await tvmaze.getCatalog('popular', 5, 0);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('anilist', 'AniList -> Jikan -> Kitsu -> Shikimori', 'existente', undefined, async () => {
      const items = await anilist.getCatalog('trending', 5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),

    // Novos gratuitos
    runCheck('library_of_congress', 'Library of Congress', 'novo-gratuito', undefined, async () => {
      const items = await loc.getNormalizedCatalog(5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('iptv_org', 'iptv-org (TV ao Vivo BR)', 'novo-gratuito', undefined, async () => {
      const res = await iptv.getLiveChannels({ country: 'BR', limit: 20 });
      return {
        items: res.channels.length,
        sample: res.channels[0] ? `${res.channels[0].name} (${res.total} canais BR)` : undefined,
      };
    }),
    runCheck('dailymotion', 'Dailymotion (Embed Oficial)', 'novo-gratuito', undefined, async () => {
      const items = await dm.searchNormalized('cinema documentary', 5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('kitsu', 'Kitsu (3º fallback anime)', 'novo-gratuito', undefined, async () => {
      const items = await kitsu.getTrendingNormalized(5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('shikimori', 'Shikimori (4º fallback anime)', 'novo-gratuito', undefined, async () => {
      const items = await shiki.getTrendingNormalized(5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('cinemeta', 'Cinemeta (Stremio Top)', 'novo-gratuito', undefined, async () => {
      const items = await cinemeta.getTopNormalized('movie', 6, 0);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('wikidata', 'Wikidata SPARQL', 'novo-gratuito', undefined, async () => {
      const enriched = await wikidata.enrichByExternalIds({ imdbId: 'tt0063350' });
      if (enriched) {
        return {
          items: 1,
          sample: `${enriched.wikidataId}${enriched.publicDomain ? ' (Domínio Público)' : ''}`,
        };
      }
      const pd = await wikidata.getPublicDomainNormalized(4);
      return { items: pd.length, sample: pd[0]?.title };
    }),
    runCheck('kinocheck', 'KinoCheck (Trailers YouTube)', 'novo-gratuito', undefined, async () => {
      const items = await kinocheck.getLatestTrailersNormalized(5);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('imdb_datasets', 'IMDb Datasets (.tsv.gz)', 'novo-gratuito', 'IMDB_DATASETS_ENABLED', async () => {
      const items = await imdbDatasets.getCatalog('top', 5);
      if (items.length > 0) {
        return { items: items.length, sample: `${items[0].title} (${items[0].rating ?? 'N/A'})` };
      }
      const probe = await fetch('https://datasets.imdbws.com/title.ratings.tsv.gz', { method: 'HEAD' });
      return {
        items: probe.ok ? 1 : 0,
        sample: probe.ok
          ? 'datasets.imdbws.com acessível (execute job daily_datasets_channels para indexar)'
          : `HTTP ${probe.status}`,
      };
    }),
    runCheck('ancine', 'Ancine (dados.gov.br)', 'novo-gratuito', 'ANCINE_DATASET_URL', async () => {
      const items = await ancine.getBrazilianCinemaNormalized(5);
      return { items: items.length, sample: items[0]?.title };
    }),

    // Opcionais em standby
    runCheck('tmdb', 'TMDB', 'opcional-standby', 'TMDB_API_KEY', async () => {
      if (!tmdb.getManifest().keyConfigured) return { items: 0, standby: true };
      const items = await tmdb.getTrending(5, 1);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('omdb', 'OMDb', 'opcional-standby', 'OMDB_API_KEY', async () => {
      if (!omdb.getManifest().keyConfigured) return { items: 0, standby: true };
      const data = await omdb.enrichByImdbId('tt0133093');
      return { items: data ? 1 : 0, sample: data ? `IMDb ${data.imdbRating}` : undefined };
    }),
    runCheck('trakt', 'Trakt', 'opcional-standby', 'TRAKT_CLIENT_ID', async () => {
      if (!trakt.getManifest().keyConfigured) return { items: 0, standby: true };
      const items = await trakt.getTrendingNormalized(5);
      return { items: items.length, sample: items[0]?.title };
    }),
    runCheck('watchmode', 'Watchmode (BR)', 'opcional-standby', 'WATCHMODE_API_KEY', async () => {
      if (!watchmode.getManifest().keyConfigured) return { items: 0, standby: true };
      const offers = await watchmode.getAvailabilityForTitle({ imdbId: 'tt0133093', region: 'BR' });
      return { items: offers.length, sample: offers[0]?.provider || 'Sem ofertas BR' };
    }),
    runCheck('streaming_availability', 'Streaming Availability', 'opcional-standby', 'STREAMING_AVAILABILITY_KEY', async () => {
      if (!streamingAvail.getManifest().keyConfigured) return { items: 0, standby: true };
      const offers = await streamingAvail.getAvailabilityForTitle({ imdbId: 'tt0133093', country: 'BR' });
      return { items: offers.length, sample: offers[0]?.provider || 'Sem ofertas BR' };
    }),
    runCheck('opensubtitles', 'OpenSubtitles (pt-BR)', 'opcional-standby', 'OPENSUBTITLES_API_KEY', async () => {
      if (!openSubtitles.getManifest().keyConfigured) return { items: 0, standby: true };
      const h = await openSubtitles.healthCheck();
      return { items: h.status === 'online' ? 1 : 0, sample: 'API pronta' };
    }),
    runCheck('fanart', 'Fanart.tv', 'opcional-standby', 'FANART_API_KEY', async () => {
      if (!fanart.getManifest().keyConfigured) return { items: 0, standby: true };
      const art = await fanart.getArtwork({ tmdbId: '603', mediaType: 'movie' });
      return { items: art?.logoUrl || art?.backdropUrl ? 1 : 0, sample: art?.logoUrl ? 'Logo HD obtido' : 'Sem arte' };
    }),
  ];

  const results = await Promise.all(checks);

  console.table(
    results.map((r) => ({
      Adaptador: r.id,
      Grupo: r.group,
      Status: r.status,
      'Latência (ms)': r.latencyMs,
      Itens: r.items,
      Amostra: r.sample.slice(0, 56),
    })),
  );

  const active = results.filter((r) => r.status === 'ACTIVE').length;
  const standby = results.filter((r) => r.status === 'STANDBY').length;
  const errors = results.filter((r) => r.status === 'ERROR').length;
  console.log(`\nResumo: ${active} ativos | ${standby} standby | ${errors} com erro/aviso (total: ${results.length})\n`);
  process.exit(0);
}

main().catch((err) => {
  console.error('Erro fatal no teste de adaptadores:', err);
  process.exit(1);
});
