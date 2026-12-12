import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Bell,
  Calendar,
  Compass,
  Film,
  Flame,
  FolderOpen,
  Home,
  Loader2,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Play,
  RefreshCw,
  Search,
  Server,
  Sparkles,
  Sun,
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
import { ReleasesView } from './components/ReleasesView.tsx';
import { OfflineIndicator, PWAInstallButton } from './components/PWAComponents.tsx';

type NavView =
  | 'home'
  | 'releases'
  | 'movies'
  | 'series'
  | 'animes'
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

const PRIMARY_SIDEBAR_ITEMS: { id: NavView; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'home', label: 'Início', Icon: Home },
  { id: 'releases', label: 'Lançamentos', Icon: Flame },
  { id: 'movies', label: 'Filmes', Icon: Film },
  { id: 'series', label: 'Séries', Icon: Tv },
  { id: 'animes', label: 'Animes', Icon: Sparkles },
  { id: 'explore', label: 'Explorar', Icon: Compass },
];

const UTILITY_SIDEBAR_ITEMS: { id: NavView; label: string; Icon: React.ComponentType<{ className?: string }> }[] = [
  { id: 'library', label: 'Biblioteca', Icon: FolderOpen },
  { id: 'calendar', label: 'Agenda', Icon: Calendar },
  { id: 'providers', label: 'Provedores', Icon: Server },
  { id: 'profile', label: 'Perfil & TV', Icon: User },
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

  // Dual-Theme (Light / Dark) synchronized with <html class="dark">
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      const saved = localStorage.getItem('lumina_theme_v1');
      return saved === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  useEffect(() => {
    const isDark = theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    try {
      localStorage.setItem('lumina_theme_v1', theme);
    } catch {
      // ignore
    }
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', isDark ? '#09090B' : '#F8F9FB');
    }
  }, [theme]);

  const [sidebarCompact, setSidebarCompact] = useState<boolean>(false);
  const [topSearchInput, setTopSearchInput] = useState<string>('');
  const [exploreQuery, setExploreQuery] = useState<string>('');

  const [view, setView] = useState<NavView>('home');
  const [inAppOnly, setInAppOnly] = useState<boolean>(true);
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
      const apiCat = target === 'movies' && sub === 'playable' ? 'playable' : target;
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

  // Quick Play: resolves verified stream, episode, saved personal stream, or official trailer directly inside CinematicPlayer
  const handleQuickPlay = useCallback(
    async (item: MediaItem) => {
      let savedCustomUrl: string | null = null;
      try {
        const raw = localStorage.getItem('lumina_custom_streams_v1');
        if (raw) {
          const map = JSON.parse(raw) as Record<string, string>;
          if (typeof map[item.id] === 'string') savedCustomUrl = map[item.id];
        }
      } catch {
        // ignore
      }

      if (!item.isPlayable && !item.hasTrailer && item.mediaType !== 'trailer' && !savedCustomUrl) {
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
        } else if (savedCustomUrl) {
          const lower = savedCustomUrl.toLowerCase();
          const fmt: 'hls' | 'dash' | 'webm' | 'mp4' = lower.includes('.m3u8')
            ? 'hls'
            : lower.includes('.mpd')
              ? 'dash'
              : lower.includes('.webm')
                ? 'webm'
                : 'mp4';
          const nowIso = new Date().toISOString();
          setPlayback({
            details,
            source: {
              id: `custom:${details.id}`,
              providerId: 'personal_library',
              providerName: 'Minha Fonte Direta',
              editionName: 'Stream próprio vinculado',
              playbackType: fmt === 'hls' ? 'hls' : 'personal',
              format: fmt,
              codec: fmt === 'webm' ? 'VP9/Opus' : 'H.264/AAC',
              bestResolution: 1080,
              language: activeProfile.preferredAudio || 'pt-BR',
              dubbed: false,
              subtitled: false,
              subtitles: [],
              audioTracks: [],
              estimatedSpeedMs: 120,
              stabilityScore: 100,
              hasAds: false,
              allowsDownload: false,
              origin: 'personal_library',
              license: {
                name: 'Fonte pessoal autorizada',
                allowsDirectPlay: true,
                allowsDownload: false,
                hasAds: false,
                verified: true,
              },
              indicators: ['recommended', 'personal_library', 'direct_play'],
              variants: [{ url: savedCustomUrl, format: fmt, resolution: 1080, label: fmt.toUpperCase() }],
              score: {
                total: 100,
                stability: 100,
                quality: 100,
                language: 100,
                speed: 100,
                subtitles: 80,
                compatibility: 100,
              },
              validatedAt: nowIso,
            },
          });
        } else if (details.trailers.length > 0) {
          const tr = details.trailers[0];
          const nowIso = new Date().toISOString();
          setPlayback({
            details,
            source: {
              id: `trailer:${tr.id}`,
              providerId: 'youtube',
              providerName: `${tr.site} (Trailer oficial)`,
              editionName: tr.name || 'Trailer oficial',
              playbackType: 'embed',
              format: 'embed',
              codec: 'Embed oficial',
              bestResolution: 1080,
              language: tr.language || 'en',
              dubbed: false,
              subtitled: false,
              subtitles: [],
              audioTracks: [],
              estimatedSpeedMs: 120,
              stabilityScore: 95,
              hasAds: false,
              allowsDownload: false,
              origin: 'official_channel',
              license: {
                name: 'Embed oficial autorizado',
                allowsDirectPlay: true,
                allowsDownload: false,
                hasAds: false,
                verified: true,
              },
              indicators: ['recommended', 'best_quality'],
              variants: [{ url: tr.embedUrl, format: 'embed', resolution: 1080, label: 'Trailer HD' }],
              score: {
                total: 92,
                stability: 95,
                quality: 95,
                language: 85,
                speed: 95,
                subtitles: 80,
                compatibility: 95,
              },
              validatedAt: nowIso,
            },
          });
        } else {
          setSelectedMedia({ id: item.id, preview: item });
          showNotice('Abra um arquivo local ou cole sua URL autorizada na ficha para assistir no player.');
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
          backdropUrl: e.posterUrl,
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

  const visibleHomeSections = useMemo(() => {
    if (!inAppOnly) return homeSections;
    return homeSections
      .map((sec) => {
        const playableItems = sec.items.filter(
          (item) => (item.isPlayable && !item.isUpcoming) || item.mediaType === 'trailer' || item.hasTrailer,
        );
        return { ...sec, items: playableItems };
      })
      .filter((sec) => sec.items.length > 0);
  }, [homeSections, inAppOnly]);

  const navigateTo = (next: NavView) => {
    setView(next);
    setCatSub('all');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleTopSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setExploreQuery(topSearchInput.trim());
    setView('explore');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="min-h-screen bg-zinc-50 text-zinc-950 dark:bg-[#09090B] dark:text-zinc-50 flex flex-row">
      {/* Cinextma-style Desktop Left Navigation Rail (always visible on md+, or always in TV mode) */}
      <aside
        className={`${
          tvMode ? 'flex w-56' : sidebarCompact ? 'hidden md:flex w-[72px]' : 'hidden md:flex w-[224px]'
        } shrink-0 bg-white dark:bg-[#111216] border-r border-zinc-200 dark:border-zinc-800/80 flex-col sticky top-0 h-screen z-30 transition-[width] duration-200`}
      >
        {/* Brand row */}
        <div className="h-14 px-4 flex items-center justify-between border-b border-zinc-200/80 dark:border-zinc-800/80 shrink-0">
          <button
            type="button"
            onClick={() => navigateTo('home')}
            className="font-display text-base font-extrabold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-2"
            title="LUMINA PLAY"
          >
            <span className="w-7 h-7 rounded-lg bg-[#006FEE] text-white inline-flex items-center justify-center font-display text-xs font-black shrink-0">
              L
            </span>
            {(!sidebarCompact || tvMode) && (
              <span>
                LUMINA <span className="text-[#006FEE]">PLAY</span>
              </span>
            )}
          </button>
          {!tvMode && !sidebarCompact && (
            <button
              type="button"
              onClick={() => setSidebarCompact(true)}
              title="Recolher menu lateral"
              className="w-7 h-7 rounded-lg text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Navigation groups */}
        <div className="flex-1 overflow-y-auto lumina-scroll p-2.5 space-y-5">
          <div className="space-y-1">
            {(!sidebarCompact || tvMode) && (
              <p className="px-2.5 pb-1 text-[11px] font-semibold text-zinc-400 dark:text-zinc-500">
                Catálogo
              </p>
            )}
            {PRIMARY_SIDEBAR_ITEMS.map(({ id, label, Icon }) => {
              const active = view === id;
              return (
                <button
                  key={id}
                  type="button"
                  title={label}
                  onClick={() => navigateTo(id)}
                  className={`w-full flex items-center ${
                    sidebarCompact && !tvMode ? 'justify-center px-0' : 'gap-3 px-3'
                  } h-10 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#006FEE]/12 text-[#006FEE] dark:bg-[#006FEE]/20 dark:text-[#60A5FA] font-semibold'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  {(!sidebarCompact || tvMode) && <span>{label}</span>}
                </button>
              );
            })}
          </div>

          <div className="border-t border-zinc-200/80 dark:border-zinc-800/80 pt-4 space-y-1">
            {(!sidebarCompact || tvMode) && (
              <p className="px-2.5 pb-1 text-[11px] font-semibold text-zinc-400 dark:text-zinc-500">
                Sua área
              </p>
            )}
            {UTILITY_SIDEBAR_ITEMS.map(({ id, label, Icon }) => {
              const active = view === id;
              return (
                <button
                  key={id}
                  type="button"
                  title={label}
                  onClick={() => navigateTo(id)}
                  className={`w-full relative flex items-center ${
                    sidebarCompact && !tvMode ? 'justify-center px-0' : 'gap-3 px-3'
                  } h-10 rounded-xl text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    active
                      ? 'bg-[#006FEE]/12 text-[#006FEE] dark:bg-[#006FEE]/20 dark:text-[#60A5FA] font-semibold'
                      : 'text-zinc-600 dark:text-zinc-400 hover:bg-zinc-100 dark:hover:bg-zinc-800/70 hover:text-zinc-950 dark:hover:text-zinc-100'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  {(!sidebarCompact || tvMode) && <span>{label}</span>}
                  {id === 'calendar' && unreadNotifs > 0 && (
                    <span
                      className={`${
                        sidebarCompact && !tvMode ? 'absolute top-2 right-3' : 'ml-auto'
                      } text-[10px] font-bold text-[#006FEE] dark:text-[#60A5FA] tabular-nums`}
                    >
                      {unreadNotifs}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>

        {/* Sidebar footer: expand button when compact */}
        {!tvMode && sidebarCompact && (
          <div className="p-2.5 border-t border-zinc-200/80 dark:border-zinc-800/80 flex justify-center">
            <button
              type="button"
              onClick={() => setSidebarCompact(false)}
              title="Expandir menu lateral"
              className="w-10 h-10 rounded-xl text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-white hover:bg-zinc-100 dark:hover:bg-zinc-800 inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <PanelLeftOpen className="w-4 h-4" />
            </button>
          </div>
        )}
      </aside>

      {/* Main Content Column */}
      <div className="flex-1 min-w-0 flex flex-col">
        <OfflineIndicator />

        {/* Sleek Cinextma-style Top Header Bar (56px, clean 3-zone) */}
        {!tvMode && (
          <header className="sticky top-0 z-30 h-14 bg-white/85 dark:bg-[#09090B]/85 backdrop-blur-md border-b border-zinc-200/80 dark:border-zinc-800/80">
            <div className="max-w-[1440px] h-full mx-auto px-4 sm:px-8 flex items-center justify-between gap-4">
              {/* Mobile Brand Wordmark */}
              <button
                type="button"
                onClick={() => navigateTo('home')}
                className="md:hidden font-display text-base font-extrabold tracking-tight text-zinc-950 dark:text-white whitespace-nowrap shrink-0 cursor-pointer"
              >
                LUMINA <span className="text-[#006FEE]">PLAY</span>
              </button>

              {/* Center/Left Instant Search Input */}
              <form onSubmit={handleTopSearchSubmit} className="flex-1 max-w-md relative">
                <Search className="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  value={topSearchInput}
                  onChange={(e) => setTopSearchInput(e.target.value)}
                  placeholder="Buscar filmes, séries, animes..."
                  aria-label="Buscar no catálogo"
                  className="w-full h-9 pl-10 pr-4 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200/90 dark:border-zinc-800 text-xs sm:text-sm text-zinc-900 dark:text-zinc-100 placeholder:text-zinc-500 focus:outline-none focus:border-[#006FEE] focus:ring-2 focus:ring-[#006FEE]/20 transition-all"
                />
              </form>

              {/* Right Utility Controls: Light/Dark Switch + Calendar Bell + Profile */}
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
                  title={theme === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro'}
                  aria-label={theme === 'dark' ? 'Mudar para tema claro' : 'Mudar para tema escuro'}
                  className="w-9 h-9 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:border-[#006FEE] hover:text-[#006FEE] dark:hover:text-white inline-flex items-center justify-center transition-colors cursor-pointer"
                >
                  {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>

                <button
                  type="button"
                  title="Calendário e Notificações"
                  onClick={() => navigateTo('calendar')}
                  className={`relative w-9 h-9 rounded-xl border inline-flex items-center justify-center transition-colors cursor-pointer ${
                    view === 'calendar'
                      ? 'bg-[#006FEE]/12 border-[#006FEE] text-[#006FEE] dark:text-[#60A5FA]'
                      : 'bg-zinc-100 dark:bg-zinc-900 border-zinc-200 dark:border-zinc-800 text-zinc-700 dark:text-zinc-300 hover:border-[#006FEE]'
                  }`}
                >
                  <Bell className="w-4 h-4" />
                  {unreadNotifs > 0 && (
                    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#006FEE] text-white text-[10px] font-bold inline-flex items-center justify-center tabular-nums">
                      {unreadNotifs}
                    </span>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => navigateTo('profile')}
                  className="inline-flex items-center gap-2 pl-1.5 pr-3 h-9 rounded-xl bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 hover:border-[#006FEE] text-xs font-medium text-zinc-900 dark:text-white whitespace-nowrap shrink-0 transition-colors cursor-pointer"
                >
                  <span
                    className="w-6 h-6 rounded-lg inline-flex items-center justify-center font-display font-bold text-[11px] text-white"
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
          <div className="fixed top-16 right-5 z-50 px-4 py-2.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#006FEE]/50 shadow-2xl flex items-center gap-2.5 text-xs text-zinc-900 dark:text-white">
            {quickPlayLoading && <Loader2 className="w-4 h-4 animate-spin text-[#006FEE]" />}
            <span>{quickPlayLoading ? 'Validando melhor fonte reproduzível...' : globalNotice}</span>
          </div>
        )}

        <main className="flex-1 pb-20 md:pb-12">
          {view === 'home' && (
            <div className="space-y-8">
              <HeroBanner
                items={homeHero}
                loading={homeLoading}
                onPlay={(item) => void handleQuickPlay(item)}
                onOpenDetails={(item) => setSelectedMedia({ id: item.id, preview: item })}
              />

              {homeError && (
                <div className="max-w-[1440px] mx-auto px-4 sm:px-8">
                  <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/40 flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3 text-sm text-red-600 dark:text-red-400">
                      <AlertCircle className="w-5 h-5 shrink-0" />
                      <span>{homeError}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => void loadHome(true)}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-xs font-medium text-zinc-900 dark:text-white cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Tentar novamente
                    </button>
                  </div>
                </div>
              )}

              <div className="max-w-[1440px] mx-auto space-y-9">
                {/* Segmented Playback Mode Filter Bar */}
                <div className="px-4 sm:px-8">
                  <div className="p-3 rounded-2xl bg-white dark:bg-[#111216] border border-zinc-200/80 dark:border-zinc-800/80 flex flex-wrap items-center justify-between gap-3">
                    <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-zinc-100 dark:bg-zinc-900">
                      <button
                        type="button"
                        onClick={() => setInAppOnly(true)}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                          inAppOnly
                            ? 'bg-[#006FEE] text-white shadow-sm'
                            : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                        }`}
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        Assistir direto no App
                      </button>
                      <button
                        type="button"
                        onClick={() => setInAppOnly(false)}
                        className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap transition-colors cursor-pointer ${
                          !inAppOnly
                            ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-950 shadow-sm'
                            : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                        }`}
                      >
                        Catálogo completo (15 seções)
                      </button>
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {inAppOnly
                        ? 'Filmes, séries, animações em domínio público/CC e trailers prontos para tocar direto no player.'
                        : 'Todo o catálogo de ficção, lançamentos recentes e calendário de estreias.'}
                    </p>
                  </div>
                </div>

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
                  <div className="px-4 sm:px-8">
                    <div className="p-4 rounded-2xl bg-white dark:bg-[#111216] border border-zinc-200 dark:border-zinc-800 flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-3">
                        <FolderOpen className="w-5 h-5 text-[#006FEE]" />
                        <div>
                          <p className="font-display text-sm font-bold text-zinc-900 dark:text-white">
                            Biblioteca Pessoal ({personalLibraries.length} conectada{personalLibraries.length > 1 ? 's' : ''})
                          </p>
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            Acesso privado ao seu servidor Jellyfin ou playlist M3U sem misturar com o catálogo público.
                          </p>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => navigateTo('library')}
                        className="px-4 py-2 rounded-xl bg-[#006FEE] hover:bg-[#005BC4] text-xs font-semibold text-white cursor-pointer whitespace-nowrap"
                      >
                        Abrir biblioteca
                      </button>
                    </div>
                  </div>
                )}

                {homeLoading && homeSections.length === 0 ? (
                  <div className="px-4 sm:px-8 space-y-8">
                    {[1, 2, 3].map((row) => (
                      <div key={row} className="space-y-3">
                        <div className="h-6 w-56 rounded bg-zinc-200 dark:bg-zinc-800 animate-pulse" />
                        <div className="flex gap-4 overflow-hidden">
                          {[1, 2, 3, 4, 5, 6].map((card) => (
                            <div
                              key={card}
                              className="w-[172px] shrink-0 aspect-[2/3] rounded-xl bg-zinc-200 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 animate-pulse"
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  visibleHomeSections.map((sec) => (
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
                          <div className="inline-flex items-center gap-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-0.5 rounded-lg">
                            {([7, 30, 90] as const).map((days) => (
                              <button
                                key={days}
                                type="button"
                                onClick={() => setReleaseWindowDays(days)}
                                className={`px-2 py-0.5 rounded text-[11px] font-semibold cursor-pointer tabular-nums ${
                                  releaseWindowDays === days
                                    ? 'bg-[#006FEE] text-white'
                                    : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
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
            <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-6 sm:py-8 space-y-6">
              <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
                <div>
                  <h1 className="font-display text-2xl sm:text-3xl font-bold text-zinc-950 dark:text-white tracking-tight">
                    {view === 'movies' ? 'Filmes' : view === 'series' ? 'Séries' : 'Animes'}
                  </h1>
                  <p className="text-sm text-zinc-600 dark:text-zinc-400 mt-1">
                    {view === 'movies'
                      ? 'Acervo de filmes de ficção em domínio público, cinema independente, clássicos restaurados e lançamentos.'
                      : view === 'series'
                        ? 'Séries completas reproduzíveis em domínio público e catálogo unificado TVMaze, TMDB e Simkl.'
                        : 'Catálogo especializado de animes via AniList, Jikan, Kitsu e Shikimori, incluindo lançamentos da temporada.'}
                  </p>
                </div>

                {view === 'movies' && (
                  <div className="inline-flex items-center gap-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-1 rounded-xl self-start">
                    {(
                      [
                        ['all', 'Todos'],
                        ['playable', 'Reproduzíveis agora'],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setCatSub(id)}
                        className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                          catSub === id
                            ? 'bg-[#006FEE] text-white'
                            : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}

                {view === 'animes' && (
                  <div className="inline-flex items-center gap-1 bg-zinc-100 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 p-1 rounded-xl self-start">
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
                          catSub === id
                            ? 'bg-[#006FEE] text-white'
                            : 'text-zinc-600 dark:text-zinc-400 hover:text-zinc-950 dark:hover:text-white'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {catError && (
                <div className="p-4 rounded-xl bg-red-500/10 border border-red-500/40 text-sm text-red-600 dark:text-red-400">
                  {catError}
                </div>
              )}

              {catLoading ? (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
                  {Array.from({ length: 12 }).map((_, i) => (
                    <div
                      key={i}
                      className="aspect-[2/3] rounded-xl bg-zinc-200 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 animate-pulse"
                    />
                  ))}
                </div>
              ) : catItems.length === 0 ? (
                <div className="py-16 text-center rounded-2xl bg-white dark:bg-[#111216] border border-zinc-200 dark:border-zinc-800 space-y-2">
                  <p className="font-display text-base font-semibold text-zinc-900 dark:text-white">
                    Nenhum item retornado neste momento
                  </p>
                  <button
                    type="button"
                    onClick={() => void loadCategory(view, catSub)}
                    className="px-4 py-2 rounded-xl bg-[#006FEE] text-xs font-semibold text-white cursor-pointer"
                  >
                    Tentar novamente
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
                  {catItems.map((item) => (
                    <MediaCard
                      key={item.id}
                      item={item}
                      fullWidth
                      onOpenDetails={(it) => setSelectedMedia({ id: it.id, preview: it })}
                      onQuickPlay={(it) => void handleQuickPlay(it)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}

          {(view === 'releases' ||
            view === 'explore' ||
            view === 'library' ||
            view === 'calendar' ||
            view === 'providers' ||
            view === 'profile') && (
            <div className="bg-[#0B0C10] text-white mx-3 sm:mx-6 my-4 rounded-2xl border border-zinc-200/90 shadow-sm dark:bg-transparent dark:mx-0 dark:my-0 dark:rounded-none dark:border-transparent dark:shadow-none">
              {view === 'releases' && (
                <ReleasesView
                  onOpenDetails={(item) => setSelectedMedia({ id: item.id, preview: item })}
                  onQuickPlay={(item) => void handleQuickPlay(item)}
                />
              )}

              {view === 'explore' && (
                <SearchExploreView
                  initialQuery={exploreQuery}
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
            </div>
          )}
        </main>

        <footer className="border-t border-zinc-200/80 dark:border-zinc-800/80 bg-white/70 dark:bg-[#111216]/70 px-4 sm:px-8 py-7 mb-14 md:mb-0">
          <div className="max-w-[1440px] mx-auto flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 text-xs text-zinc-500 dark:text-zinc-400">
            <div className="space-y-1.5 max-w-3xl">
              <p className="font-display font-bold text-zinc-900 dark:text-white">LUMINA PLAY</p>
              <p>
                Vídeo completo legal (domínio público / CC): Internet Archive · Library of Congress (National Screening Room) · Europeana · PeerTube · Vimeo Creative Commons · Biblioteca Pessoal (M3U/Jellyfin). Catálogo & metadados: TVMaze · AniList · Jikan · Kitsu · Shikimori · Anime Offline DB · Cinemeta · Wikidata · Wikipédia PT · Ancine (dados.gov.br) · IMDb Datasets (uso não comercial) · OMDb · MDBList · Fanart.tv · OpenSubtitles.
              </p>
              <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
                Atribuições obrigatórias: Este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB · Onde assistir por JustWatch (via TMDB), Watchmode.com e Streaming Availability · Calendários e ranking "Em alta no Simkl" por Simkl · Tendências e aguardados via Trakt · Trailers oficiais por KinoCheck e YouTube.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-4 shrink-0">
              <PWAInstallButton compact />
              <button
                type="button"
                onClick={() => navigateTo('providers')}
                className="text-zinc-600 dark:text-zinc-300 hover:text-[#006FEE] dark:hover:text-white cursor-pointer"
              >
                Central de Fontes
              </button>
              <a
                href="/api/health/sources"
                target="_blank"
                rel="noopener noreferrer"
                className="text-zinc-600 dark:text-zinc-300 hover:text-[#006FEE] dark:hover:text-white"
              >
                Saúde das APIs
              </a>
              <a
                href="/api/v1/docs"
                target="_blank"
                rel="noopener noreferrer"
                className="text-zinc-600 dark:text-zinc-300 hover:text-[#006FEE] dark:hover:text-white"
              >
                API OpenAPI
              </a>
            </div>
          </div>
        </footer>

        {/* Thumb-friendly Mobile Bottom Tab Bar (56px, <= 15% mobile viewport cap) */}
        {!tvMode && (
          <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 h-14 bg-white/95 dark:bg-[#111216]/95 backdrop-blur-md border-t border-zinc-200 dark:border-zinc-800 grid grid-cols-5">
            {(
              [
                ['home', 'Início', Home],
                ['releases', 'Novos', Flame],
                ['explore', 'Explorar', Compass],
                ['library', 'Biblioteca', FolderOpen],
                ['profile', 'Perfil', User],
              ] as const
            ).map(([id, label, Icon]) => {
              const active = view === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => navigateTo(id)}
                  className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 text-[10px] font-medium cursor-pointer transition-colors ${
                    active ? 'text-[#006FEE] dark:text-[#60A5FA] font-semibold' : 'text-zinc-500 dark:text-zinc-400'
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </nav>
        )}
      </div>

      {/* "Ver todos" Paginated Section Modal with Responsive Poster Grid */}
      {viewAll && (
        <div className="fixed inset-0 z-40 bg-zinc-50/95 dark:bg-[#09090B]/95 backdrop-blur-md overflow-y-auto lumina-scroll">
          <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-8 space-y-6">
            <div className="flex items-start justify-between gap-4 border-b border-zinc-200 dark:border-zinc-800 pb-4">
              <div>
                <h2 className="font-display text-2xl font-bold text-zinc-950 dark:text-white">{viewAll.title}</h2>
                {viewAll.subtitle && <p className="text-xs text-zinc-600 dark:text-zinc-400 mt-1">{viewAll.subtitle}</p>}
                <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1 tabular-nums">
                  Exibindo {viewAll.items.length} de {viewAll.total} títulos
                </p>
              </div>
              <button
                type="button"
                onClick={() => setViewAll(null)}
                className="w-9 h-9 rounded-xl bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-900 dark:text-white inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-4 sm:gap-5">
              {viewAll.items.map((item) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  variant="poster"
                  fullWidth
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
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#006FEE] hover:bg-[#005BC4] text-sm font-semibold text-white cursor-pointer disabled:opacity-50"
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
