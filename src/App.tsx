import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Calendar,
  Compass,
  Film,
  FolderOpen,
  Home,
  Loader2,
  Radio,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Tv,
  User,
  X,
} from 'lucide-react';
import type { EpisodeItem, HomeSection, MediaDetails, MediaItem, ResolvedSource } from './shared/types.ts';
import { LuminaProvider, useLumina } from './context/LuminaContext.tsx';
import { luminaApi } from './lib/api.ts';
import { prefetcher } from './lib/prefetcher.ts';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { HeroBanner } from './components/HeroBanner.tsx';
import { CarouselRow } from './components/CarouselRow.tsx';
import { MediaCard } from './components/MediaCard.tsx';
import { MediaDetailModal } from './components/MediaDetailModal.tsx';
import { CinematicPlayer } from './components/CinematicPlayer.tsx';
import { SearchExploreView } from './components/SearchExploreView.tsx';
import { PersonalLibraryView } from './components/PersonalLibraryView.tsx';
import { CalendarView } from './components/CalendarView.tsx';
import { ProvidersAdminView } from './components/ProvidersAdminView.tsx';
import { ProfileSettingsView } from './components/ProfileSettingsView.tsx';
import { LiveTvView } from './components/LiveTvView.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAComponents.tsx';

type NavView =
  | 'home'
  | 'movies'
  | 'series'
  | 'animes'
  | 'live'
  | 'explore'
  | 'library'
  | 'calendar'
  | 'providers'
  | 'profile';

interface ActivePlayback {
  details: MediaDetails;
  source: ResolvedSource;
  episode?: EpisodeItem;
  watchPartyCode?: string;
}

interface ViewAllModalState {
  sectionId: string;
  title: string;
  subtitle?: string;
  items: MediaItem[];
  page: number;
  total: number;
  hasMore: boolean;
  loading: boolean;
}

const NAV_ITEMS: { id: NavView; label: string }[] = [
  { id: 'home', label: 'Início' },
  { id: 'movies', label: 'Filmes' },
  { id: 'series', label: 'Séries' },
  { id: 'animes', label: 'Animes' },
  { id: 'live', label: 'TV ao Vivo' },
  { id: 'explore', label: 'Explorar' },
];

const LuminaShell: React.FC = () => {
  const {
    activeProfile,
    adFreeOnly,
    ecoMode,
    region,
    releaseWindowDays,
    setReleaseWindowDays,
    entries,
    personalLibraries,
    notifications,
    sourceWeights,
    tvMode,
  } = useLumina();

  useEffect(() => {
    prefetcher.setEcoMode(ecoMode);
  }, [ecoMode]);

  const [view, setView] = useState<NavView>('home');
  const [homeHero, setHomeHero] = useState<MediaItem[]>([]);
  const [homeSections, setHomeSections] = useState<HomeSection[]>([]);
  const [homeLoading, setHomeLoading] = useState(true);
  const [homeError, setHomeError] = useState<string | null>(null);

  // "Ver todos" paginated drawer
  const [viewAll, setViewAll] = useState<ViewAllModalState | null>(null);

  // Category catalog state
  const [catItems, setCatItems] = useState<MediaItem[]>([]);
  const [catLoading, setCatLoading] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [catSub, setCatSub] = useState<string>('all');

  // Detail modal & Player state
  const [selectedMedia, setSelectedMedia] = useState<{ id: string; preview?: MediaItem } | null>(null);
  const [playback, setPlayback] = useState<ActivePlayback | null>(null);
  const [quickPlayLoading, setQuickPlayLoading] = useState(false);
  const [globalNotice, setGlobalNotice] = useState<string | null>(null);

  const showNotice = useCallback((msg: string) => {
    setGlobalNotice(msg);
    window.setTimeout(() => setGlobalNotice((cur) => (cur === msg ? null : cur)), 4000);
  }, []);

  // Load Home feed (respects adFreeOnly, region, releaseWindowDays)
  const loadHome = useCallback(
    async (bypassCache = false) => {
      setHomeLoading(true);
      setHomeError(null);
      try {
        const res = await luminaApi.getHome(adFreeOnly, region, releaseWindowDays, bypassCache);
        setHomeHero(res.hero);
        setHomeSections(res.sections);
      } catch (err: unknown) {
        setHomeError(err instanceof Error ? err.message : 'Falha ao carregar o catálogo inicial.');
      } finally {
        setHomeLoading(false);
      }
    },
    [adFreeOnly, region, releaseWindowDays],
  );

  useEffect(() => {
    void loadHome();
  }, [loadHome]);

  // Open "Ver todos" paginated section view
  const openSectionViewAll = useCallback(
    async (sec: HomeSection) => {
      setViewAll({
        sectionId: sec.id,
        title: sec.title,
        subtitle: sec.subtitle,
        items: sec.items,
        page: 1,
        total: sec.totalAvailable || sec.items.length,
        hasMore: Boolean(sec.hasMore),
        loading: true,
      });
      try {
        const res = await luminaApi.getSectionPage(sec.id, 1, 24, adFreeOnly, region, releaseWindowDays);
        setViewAll({
          sectionId: sec.id,
          title: sec.title,
          subtitle: sec.subtitle,
          items: res.items,
          page: res.page,
          total: res.total,
          hasMore: res.hasMore,
          loading: false,
        });
      } catch {
        setViewAll((prev) => (prev ? { ...prev, loading: false } : null));
      }
    },
    [adFreeOnly, region, releaseWindowDays],
  );

  const loadMoreViewAll = useCallback(async () => {
    if (!viewAll || viewAll.loading || !viewAll.hasMore) return;
    const nextPage = viewAll.page + 1;
    setViewAll((prev) => (prev ? { ...prev, loading: true } : null));
    try {
      const res = await luminaApi.getSectionPage(viewAll.sectionId, nextPage, 24, adFreeOnly, region, releaseWindowDays);
      setViewAll((prev) =>
        prev
          ? {
              ...prev,
              items: [...prev.items, ...res.items],
              page: res.page,
              total: res.total,
              hasMore: res.hasMore,
              loading: false,
            }
          : null,
      );
    } catch {
      setViewAll((prev) => (prev ? { ...prev, loading: false } : null));
    }
  }, [adFreeOnly, region, releaseWindowDays, viewAll]);

  // Deep link support (?media=...)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const mediaParam = params.get('media');
    if (mediaParam) {
      setSelectedMedia({ id: mediaParam });
    }
  }, []);

  // Load Category pages
  const loadCategory = useCallback(async (target: 'movies' | 'series' | 'animes', sub: string) => {
    setCatLoading(true);
    setCatError(null);
    try {
      const apiCat =
        target === 'movies' && sub === 'playable'
          ? 'playable'
          : target === 'movies' && sub === 'documentaries'
            ? 'documentaries'
            : target;
      const res = await luminaApi.getCategory(apiCat, sub !== 'all' ? sub : undefined);
      setCatItems(res.items);
    } catch (err: unknown) {
      setCatError(err instanceof Error ? err.message : 'Erro ao carregar esta categoria.');
    } finally {
      setCatLoading(false);
    }
  }, []);

  useEffect(() => {
    if (view === 'movies' || view === 'series' || view === 'animes') {
      void loadCategory(view, catSub);
    }
  }, [view, catSub, loadCategory]);

  // Quick Play: resolves verified stream or episode first; falls back to Detail modal if no direct stream
  const handleQuickPlay = useCallback(
    async (item: MediaItem) => {
      if (!item.isPlayable || item.isUpcoming) {
        setSelectedMedia({ id: item.id, preview: item });
        return;
      }
      setQuickPlayLoading(true);
      try {
        const details = await luminaApi.getMediaDetails(item.id, sourceWeights, activeProfile.preferredAudio);
        let matchedEp: EpisodeItem | undefined;
        if (item.id.startsWith('ia-ep:') && details.seasons) {
          for (const s of details.seasons) {
            const found = s.episodes.find((ep) => ep.id === item.id);
            if (found) {
              matchedEp = found;
              break;
            }
          }
        } else if (details.seasons?.[0]?.episodes?.[0]?.isPlayable) {
          matchedEp = details.seasons[0].episodes[0];
        }

        const targetSource = matchedEp?.sources?.[0] || details.sources[0];
        if (targetSource) {
          setPlayback({ details, source: targetSource, episode: matchedEp });
        } else {
          setSelectedMedia({ id: item.id, preview: item });
          showNotice('Nenhuma fonte direta verificada foi encontrada; exibindo ficha completa.');
        }
      } catch {
        setSelectedMedia({ id: item.id, preview: item });
      } finally {
        setQuickPlayLoading(false);
      }
    },
    [activeProfile.preferredAudio, showNotice, sourceWeights],
  );

  // Join Watch Party from Profile view
  const handleJoinWatchParty = useCallback(
    async (roomCode: string) => {
      setQuickPlayLoading(true);
      try {
        const { state } = await luminaApi.getWatchParty(roomCode);
        const details = await luminaApi.getMediaDetails(state.mediaId, sourceWeights, activeProfile.preferredAudio);
        if (details.sources.length > 0) {
          setPlayback({ details, source: details.sources[0], watchPartyCode: state.roomCode });
        } else {
          showNotice('Esta sala Watch Party usa um título sem stream direto aberto no momento.');
        }
      } catch (err: unknown) {
        showNotice(err instanceof Error ? err.message : 'Sala Watch Party não encontrada.');
      } finally {
        setQuickPlayLoading(false);
      }
    },
    [activeProfile.preferredAudio, showNotice, sourceWeights],
  );

  // Personal Continue Watching & Watchlist carousels
  const continueItems: MediaItem[] = useMemo(
    () =>
      entries
        .filter((e) => e.progressSeconds > 15 && !e.watched)
        .slice(0, 12)
        .map((e) => ({
          id: e.mediaKey,
          providerId: e.providerId || 'saved',
          providerName: e.providerId || 'Continuar',
          mediaType: e.mediaType,
          title: e.title,
          synopsis: '',
          year: e.year,
          genres: [],
          languages: [],
          posterUrl: e.posterUrl,
          backdropUrl: e.posterUrl,
          hasAds: false,
          isFree: true,
          isPlayable: true,
          availability: 'free_ad_free',
          externalIds: {},
          provenance: ['Progresso salvo'],
        })),
    [entries],
  );

  const watchlistItems: MediaItem[] = useMemo(
    () =>
      entries
        .filter((e) => e.inWatchlist)
        .slice(0, 12)
        .map((e) => ({
          id: e.mediaKey,
          providerId: e.providerId || 'saved',
          providerName: e.providerId || 'Minha Lista',
          mediaType: e.mediaType,
          title: e.title,
          synopsis: '',
          year: e.year,
          genres: [],
          languages: [],
          posterUrl: e.posterUrl,
          hasAds: false,
          isFree: true,
          isPlayable: true,
          availability: 'free_ad_free',
          externalIds: {},
          provenance: ['Minha Lista'],
        })),
    [entries],
  );

  const unreadNotifs = notifications.filter((n) => !n.read).length;

  const navigateTo = (next: NavView) => {
    setView(next);
    setCatSub('all');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className={`min-h-screen bg-[#07080C] text-white flex ${tvMode ? 'flex-row' : 'flex-col'}`}>
      {tvMode && (
        <aside className="w-56 shrink-0 bg-[#0D1017] border-r border-[#282E3A] p-4 flex flex-col gap-2 sticky top-0 h-screen">
          <div className="px-3 py-3 font-display text-lg font-extrabold tracking-tight text-white">
            LUMINA PLAY
          </div>
          {(
            [
              ['explore', 'Buscar', Search],
              ['home', 'Início', Home],
              ['movies', 'Filmes', Film],
              ['series', 'Séries', Tv],
              ['animes', 'Animes', Sparkles],
              ['live', 'TV ao Vivo', Radio],
              ['calendar', 'Agenda', Calendar],
              ['library', 'Biblioteca', FolderOpen],
              ['providers', 'Provedores', Server],
              ['profile', 'Perfil & TV', User],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => navigateTo(id)}
              className={`flex items-center gap-3 px-3.5 py-3 rounded-xl text-sm font-medium transition-colors cursor-pointer ${
                view === id ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:bg-[#141821] hover:text-white'
              }`}
            >
              <Icon className="w-4 h-4 shrink-0" />
              <span>{label}</span>
            </button>
          ))}
        </aside>
      )}

      <div className="flex-1 min-w-0 flex flex-col">
        <OfflineIndicator />

        {!tvMode && (
          <header className="sticky top-0 z-30 h-16 bg-[#07080C]/85 backdrop-blur-md border-b border-[#282E3A]/60">
            <div className="max-w-[1440px] h-full mx-auto px-5 sm:px-10 flex items-center justify-between gap-8">
              <button
                type="button"
                onClick={() => navigateTo('home')}
                className="font-display text-lg sm:text-xl font-extrabold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                LUMINA <span className="text-[#7755FF]">PLAY</span>
              </button>

              <nav className="hidden md:flex items-center gap-6 text-sm font-medium">
                {NAV_ITEMS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => navigateTo(item.id)}
                    className={`whitespace-nowrap shrink-0 transition-colors cursor-pointer py-1 border-b-2 ${
                      view === item.id
                        ? 'text-white border-[#7755FF]'
                        : 'text-[#A8ADBD] border-transparent hover:text-white'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </nav>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  title="Biblioteca Pessoal"
                  onClick={() => navigateTo('library')}
                  className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
                    view === 'library'
                      ? 'bg-[#7755FF]/20 text-[#A58AFF]'
                      : 'text-[#A8ADBD] hover:text-white hover:bg-[#141821]'
                  }`}
                >
                  <FolderOpen className="w-4 h-4" />
                  <span className="hidden lg:inline">Biblioteca</span>
                </button>

                <button
                  type="button"
                  title="Calendário e Notificações"
                  onClick={() => navigateTo('calendar')}
                  className={`relative w-9 h-9 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                    view === 'calendar' ? 'bg-[#7755FF]/20 text-[#A58AFF]' : 'text-[#A8ADBD] hover:text-white hover:bg-[#141821]'
                  }`}
                >
                  <Bell className="w-4 h-4" />
                  {unreadNotifs > 0 && (
                    <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#7755FF]" />
                  )}
                </button>

                <button
                  type="button"
                  title="Central de Provedores & Admin"
                  onClick={() => navigateTo('providers')}
                  className={`w-9 h-9 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                    view === 'providers' ? 'bg-[#7755FF]/20 text-[#A58AFF]' : 'text-[#A8ADBD] hover:text-white hover:bg-[#141821]'
                  }`}
                >
                  <Server className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={() => navigateTo('profile')}
                  className="inline-flex items-center gap-2 pl-1.5 pr-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-white whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  <span
                    className="w-6 h-6 rounded-md inline-flex items-center justify-center font-display font-bold text-[11px] text-white"
                    style={{ backgroundColor: activeProfile.avatarColor }}
                  >
                    {activeProfile.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="hidden sm:inline max-w-[90px] truncate">{activeProfile.name}</span>
                </button>
              </div>
            </div>
          </header>
        )}

        {(quickPlayLoading || globalNotice) && (
          <div className="fixed top-20 right-5 z-50 px-4 py-2.5 rounded-xl bg-[#141821] border border-[#7755FF]/60 shadow-2xl flex items-center gap-2.5 text-xs text-white">
            {quickPlayLoading && <Loader2 className="w-4 h-4 animate-spin text-[#7755FF]" />}
            <span>{quickPlayLoading ? 'Validando melhor fonte reproduzível...' : globalNotice}</span>
          </div>
        )}

        <main className="flex-1 pb-24 md:pb-12">
          {view === 'home' && (
            <div className="space-y-10">
              <HeroBanner
                items={homeHero}
                loading={homeLoading}
                onPlay={(item) => void handleQuickPlay(item)}
                onOpenDetails={(item) => setSelectedMedia({ id: item.id, preview: item })}
              />

              {homeError && (
                <div className="max-w-[1440px] mx-auto px-5 sm:px-10">
                  <div className="p-4 rounded-xl bg-[#F05252]/10 border border-[#F05252]/40 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3 text-sm text-[#F05252]">
                      <AlertCircle className="w-5 h-5 shrink-0" />
                      <span>{homeError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadHome(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#141821] text-xs font-medium text-white cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Tentar novamente
                    </button>
                  </div>
                </div>
              )}

              <div className="max-w-[1440px] mx-auto space-y-10">
                {continueItems.length > 0 && (
                  <CarouselRow
                    title="Continue assistindo"
                    subtitle={`Retome de onde parou no perfil ${activeProfile.name}`}
                    items={continueItems}
                    variant="continue"
                    onOpenDetails={(item) => setSelectedMedia({ id: item.id, preview: item })}
                    onQuickPlay={(item) => void handleQuickPlay(item)}
                  />
                )}

                {watchlistItems.length > 0 && (
                  <CarouselRow
                    title="Minha Lista"
                    subtitle="Títulos salvos para assistir depois"
                    items={watchlistItems}
                    variant="poster"
                    onOpenDetails={(item) => setSelectedMedia({ id: item.id, preview: item })}
                    onQuickPlay={(item) => void handleQuickPlay(item)}
                  />
                )}

                {personalLibraries.length > 0 && (
                  <div className="px-5 sm:px-10">
                    <div className="p-4 rounded-xl bg-[#0D1017] border border-[#282E3A] flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <FolderOpen className="w-5 h-5 text-[#A58AFF]" />
                        <div>
                          <p className="font-display text-sm font-bold text-white">
                            Biblioteca Pessoal ({personalLibraries.length} conectada{personalLibraries.length > 1 ? 's' : ''})
                          </p>
                          <p className="text-xs text-[#777F91]">
                            Acesso privado ao seu servidor Jellyfin ou playlist M3U sem misturar com o catálogo público.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigateTo('library')}
                        className="px-3.5 py-1.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-xs font-semibold text-white cursor-pointer"
                      >
                        Abrir biblioteca
                      </button>
                    </div>
                  </div>
                )}

                {homeLoading && homeSections.length === 0 ? (
                  <div className="px-5 sm:px-10 space-y-8">
                    {[1, 2, 3].map((row) => (
                      <div key={row} className="space-y-3">
                        <div className="h-6 w-56 rounded bg-[#141821] animate-pulse" />
                        <div className="flex gap-4 overflow-hidden">
                          {[1, 2, 3, 4, 5, 6].map((card) => (
                            <div
                              key={card}
                              className="w-[170px] shrink-0 aspect-[2/3] rounded-xl bg-[#141821] border border-[#282E3A] animate-pulse"
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  homeSections.map((sec) => (
                    <CarouselRow
                      key={sec.id}
                      title={sec.title}
                      subtitle={sec.subtitle}
                      items={sec.items}
                      variant={sec.cardVariant}
                      totalAvailable={sec.totalAvailable}
                      hasMore={sec.hasMore}
                      onViewAll={() => void openSectionViewAll(sec)}
                      headerExtra={
                        sec.supportsWindowFilter ? (
                          <div className="inline-flex items-center gap-1 bg-[#141821] border border-[#282E3A] p-0.5 rounded-lg">
                            {([7, 30, 90] as const).map((days) => (
                              <button
                                key={days}
                                type="button"
                                onClick={() => setReleaseWindowDays(days)}
                                className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer tabular-nums ${
                                  releaseWindowDays === days
                                    ? 'bg-[#7755FF] text-white'
                                    : 'text-[#A8ADBD] hover:text-white'
                                }`}
                              >
                                {days}d
                              </button>
                            ))}
                          </div>
                        ) : undefined
                      }
                      onOpenDetails={(item) => setSelectedMedia({ id: item.id, preview: item })}
                      onQuickPlay={(item) => void handleQuickPlay(item)}
                    />
                  ))
                )}
              </div>
            </div>
          )}

          {(view === 'movies' || view === 'series' || view === 'animes') && (
            <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
                    {view === 'movies' ? 'Filmes' : view === 'series' ? 'Séries' : 'Animes'}
                  </h1>
                  <p className="text-sm text-[#A8ADBD] mt-1">
                    {view === 'movies'
                      ? 'Acervo expandido de filmes em domínio público, cinema independente, documentários e lançamentos.'
                      : view === 'series'
                        ? 'Séries completas reproduzíveis em domínio público e catálogo unificado TVMaze.'
                        : 'Catálogo especializado de animes via AniList e Jikan, incluindo futuros lançamentos.'}
                  </p>
                </div>

                {view === 'movies' && (
                  <div className="flex items-center gap-1.5 bg-[#141821] border border-[#282E3A] p-1 rounded-xl self-start">
                    {(
                      [
                        ['all', 'Todos'],
                        ['playable', 'Reproduzíveis agora'],
                        ['documentaries', 'Documentários'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setCatSub(id)}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                          catSub === id ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {view === 'animes' && (
                  <div className="flex items-center gap-1.5 bg-[#141821] border border-[#282E3A] p-1 rounded-xl self-start">
                    {(
                      [
                        ['all', 'Populares'],
                        ['season', 'Em exibição'],
                        ['upcoming', 'Em breve'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setCatSub(id)}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                          catSub === id ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {catError && (
                <div className="p-4 rounded-xl bg-[#F05252]/10 border border-[#F05252]/40 text-sm text-[#F05252]">
                  {catError}
                </div>
              )}

              {catLoading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
                  {Array.from({ length: 12 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-[2/3] rounded-xl bg-[#141821] border border-[#282E3A] animate-pulse"
                    />
                  ))}
                </div>
              ) : catItems.length === 0 ? (
                <div className="py-16 text-center rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-2">
                  <p className="font-display text-base font-semibold text-white">
                    Nenhum item retornado neste momento
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadCategory(view, catSub)}
                    className="px-4 py-2 rounded-lg bg-[#7755FF] text-xs font-semibold text-white cursor-pointer"
                  >
                    Tentar novamente
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap gap-4">
                  {catItems.map((item) => (
                    <MediaCard
                      key={item.id}
                      item={item}
                      onOpenDetails={(it) => setSelectedMedia({ id: it.id, preview: it })}
                      onQuickPlay={(it) => void handleQuickPlay(it)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {view === 'live' && <LiveTvView />}

          {view === 'explore' && (
            <SearchExploreView
              onOpenDetails={(item) => setSelectedMedia({ id: item.id, preview: item })}
              onQuickPlay={(item) => void handleQuickPlay(item)}
            />
          )}

          {view === 'library' && (
            <PersonalLibraryView
              onStartPlayback={(details, source) => setPlayback({ details, source })}
            />
          )}

          {view === 'calendar' && (
            <CalendarView
              onOpenMediaId={(mediaId, preview) => setSelectedMedia({ id: mediaId, preview })}
            />
          )}

          {view === 'providers' && <ProvidersAdminView />}

          {view === 'profile' && (
            <ProfileSettingsView
              onOpenMediaId={(mediaId, preview) => setSelectedMedia({ id: mediaId, preview })}
              onJoinWatchParty={(code) => void handleJoinWatchParty(code)}
            />
          )}
        </main>

        <footer className="border-t border-[#282E3A]/60 bg-[#0D1017]/60 px-5 sm:px-10 py-8 mb-16 md:mb-0">
          <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-[#777F91]">
            <div className="space-y-1.5 max-w-3xl">
              <p className="font-display font-bold text-white">LUMINA PLAY</p>
              <p>
                Fontes abertas & metadados legais: Internet Archive · Library of Congress · iptv-org · Dailymotion (Embed) · Wikimedia Commons · PeerTube · NASA · TVMaze · AniList · Jikan · Kitsu · Shikimori · Cinemeta · Wikidata · KinoCheck · Ancine (dados.gov.br) · IMDb Datasets (uso não comercial) · Jellyfin.
              </p>
              <p className="text-[11px] text-[#777F91]/90">
                Atribuições obrigatórias: Este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB · Disponibilidade de streaming por Watchmode.com · Trailers por KinoCheck · Tendências via Trakt.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 shrink-0">
              <PWAInstallButton compact />
              <button
                type="button"
                onClick={() => navigateTo('providers')}
                className="text-[#A8ADBD] hover:text-white cursor-pointer"
              >
                Central de Fontes
              </button>
              <a href="/api/health/sources" target="_blank" rel="noopener noreferrer" className="text-[#A8ADBD] hover:text-white">
                Saúde das APIs
              </a>
              <a href="/api/v1/docs" target="_blank" rel="noopener noreferrer" className="text-[#A8ADBD] hover:text-white">
                API OpenAPI
              </a>
            </div>
          </div>
        </footer>

        {!tvMode && (
          <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 h-16 bg-[#0D1017]/95 backdrop-blur-md border-t border-[#282E3A] grid grid-cols-5">
            {(
              [
                ['home', 'Início', Home],
                ['live', 'TV ao Vivo', Radio],
                ['explore', 'Explorar', Compass],
                ['library', 'Biblioteca', FolderOpen],
                ['profile', 'Perfil', User],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => navigateTo(id)}
                className={`flex flex-col items-center justify-center gap-1 text-[10px] font-medium cursor-pointer ${
                  view === id ? 'text-[#A58AFF]' : 'text-[#777F91]'
                }`}
              >
                <Icon className="w-4 h-4" />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        )}
      </div>

      {/* "Ver todos" Paginated Section Modal */}
      {viewAll && (
        <div className="fixed inset-0 z-40 bg-black/85 backdrop-blur-sm overflow-y-auto lumina-scroll">
          <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-6">
            <div className="flex items-start justify-between gap-4 border-b border-[#282E3A] pb-4">
              <div>
                <h2 className="font-display text-2xl font-bold text-white">{viewAll.title}</h2>
                {viewAll.subtitle && <p className="text-xs text-[#A8ADBD] mt-1">{viewAll.subtitle}</p>}
                <p className="text-xs text-[#777F91] mt-1 tabular-nums">
                  Exibindo {viewAll.items.length} de {viewAll.total} títulos
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewAll(null)}
                className="w-9 h-9 rounded-lg bg-[#141821] border border-[#282E3A] text-white inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="flex flex-wrap gap-4">
              {viewAll.items.map((item) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  variant="poster"
                  onOpenDetails={(it) => {
                    setViewAll(null);
                    setSelectedMedia({ id: it.id, preview: it });
                  }}
                  onQuickPlay={(it) => {
                    setViewAll(null);
                    void handleQuickPlay(it);
                  }}
                />
              ))}
            </div>

            {viewAll.hasMore && (
              <div className="flex justify-center pt-4">
                <button
                  type="button"
                  disabled={viewAll.loading}
                  onClick={() => void loadMoreViewAll()}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#7755FF] hover:bg-[#6644EE] text-sm font-semibold text-white cursor-pointer disabled:opacity-50"
                >
                  {viewAll.loading && <Loader2 className="w-4 h-4 animate-spin" />}
                  Carregar mais
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Media Detail Modal */}
      {selectedMedia && !playback && (
        <MediaDetailModal
          mediaId={selectedMedia.id}
          initialItem={selectedMedia.preview}
          onClose={() => setSelectedMedia(null)}
          onOpenOther={(other) => setSelectedMedia({ id: other.id, preview: other })}
          onStartPlayback={(details, source, watchPartyCode, episode) => {
            setSelectedMedia(null);
            setPlayback({ details, source, watchPartyCode, episode });
          }}
        />
      )}

      {/* Fullscreen Cinematic Video Player */}
      {playback && (
        <CinematicPlayer
          details={playback.details}
          initialSource={playback.source}
          activeEpisode={playback.episode}
          initialWatchPartyCode={playback.watchPartyCode}
          onSelectEpisode={(ep, src) =>
            setPlayback((prev) => (prev ? { ...prev, episode: ep, source: src } : null))
          }
          onClose={() => setPlayback(null)}
        />
      )}
    </div>
  );
};

export default function App() {
  return (
    <ErrorBoundary>
      <LuminaProvider>
        <LuminaShell />
      </LuminaProvider>
    </ErrorBoundary>
  );
}
