import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Filter,
  Loader2,
  Mic,
  MicOff,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type { MediaItem, MediaType, RecommendationRequest, SearchFilters } from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { luminaApi } from '../lib/api.ts';
import { MediaCard } from './MediaCard.tsx';

interface SearchExploreViewProps {
  initialQuery?: string;
  onOpenDetails: (item: MediaItem) => void;
  onQuickPlay: (item: MediaItem) => void;
}

const GENRES = [
  'Ação',
  'Aventura',
  'Animação',
  'Anime',
  'Comédia',
  'Crime',
  'Drama',
  'Fantasia',
  'Ficção científica',
  'Guerra',
  'Mistério',
  'Musical',
  'Romance',
  'Suspense',
  'Terror',
  'Faroeste',
  'Família',
  'Infantil',
];

const PROVIDERS = [
  { id: 'all', label: 'Todos os provedores' },
  { id: 'internet_archive', label: 'Internet Archive' },
  { id: 'library_of_congress', label: 'Library of Congress (Screening Room)' },
  { id: 'peertube', label: 'PeerTube (Filmes & Animação)' },
  { id: 'europeana', label: 'Europeana (Acervo Europeu)' },
  { id: 'vimeo', label: 'Vimeo Creative Commons' },
  { id: 'simkl', label: 'Simkl (Calendário & Tendências)' },
  { id: 'cinemeta', label: 'Cinemeta (Stremio)' },
  { id: 'kinocheck', label: 'KinoCheck (Trailers)' },
  { id: 'ancine', label: 'Ancine (Cinema BR)' },
  { id: 'tvmaze', label: 'TVMaze' },
  { id: 'anilist', label: 'AniList / Jikan / Kitsu / Shikimori' },
  { id: 'tmdb', label: 'TMDB (se configurado)' },
  { id: 'trakt', label: 'Trakt (se configurado)' },
];

const MOODS: { id: NonNullable<RecommendationRequest['mood']>; label: string }[] = [
  { id: 'classic', label: 'Clássico de cinema' },
  { id: 'space', label: 'Ficção Científica' },
  { id: 'thrill', label: 'Suspense & Mistério' },
  { id: 'laugh', label: 'Comédia & Leveza' },
  { id: 'epic', label: 'Aventura & Fantasia' },
  { id: 'think', label: 'Drama & Reflexão' },
  { id: 'relax', label: 'Curtas & Animação' },
];

interface SpeechRecognitionInstance {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

const RECENT_SEARCH_KEY = 'lumina_recent_searches_v1';

export const SearchExploreView: React.FC<SearchExploreViewProps> = ({
  initialQuery = '',
  onOpenDetails,
  onQuickPlay,
}) => {
  const { adFreeOnly, region, setRegion, entries, savedFilters, saveFilterPreset, removeFilterPreset } = useLumina();

  const [tabMode, setTabMode] = useState<'explore' | 'surprise'>('explore');
  const [filters, setFilters] = useState<SearchFilters>({
    query: initialQuery,
    mediaType: 'all',
    genre: '',
    language: '',
    region,
    mode: 'full_catalog',
    providerId: 'all',
    freeOnly: false,
    adFreeOnly,
    playableOnly: false,
    page: 1,
    limit: 36,
  });

  useEffect(() => {
    if (initialQuery !== undefined) {
      setFilters((prev) => (prev.query === initialQuery ? prev : { ...prev, query: initialQuery, page: 1 }));
    }
  }, [initialQuery]);

  const [results, setResults] = useState<MediaItem[]>([]);
  const [totalResults, setTotalResults] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [providersQueried, setProvidersQueried] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(true);
  const [presetName, setPresetName] = useState('');
  const [listening, setListening] = useState(false);

  // Instant autocomplete + recent search history
  const [suggestions, setSuggestions] = useState<
    { id: string; title: string; year?: number; mediaType: string; isPlayable: boolean; providerName: string }[]
  >([]);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [recentSearches, setRecentSearches] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(RECENT_SEARCH_KEY);
      return raw ? (JSON.parse(raw) as string[]).slice(0, 6) : [];
    } catch {
      return [];
    }
  });

  // Surprise Me state
  const [mood, setMood] = useState<NonNullable<RecommendationRequest['mood']>>('classic');
  const [maxMinutes, setMaxMinutes] = useState<number>(120);
  const [company, setCompany] = useState<NonNullable<RecommendationRequest['company']>>('solo');
  const [surprisePlayableOnly, setSurprisePlayableOnly] = useState<boolean>(true);
  const [surpriseItems, setSurpriseItems] = useState<MediaItem[]>([]);
  const [surpriseReason, setSurpriseReason] = useState<string>('');
  const [surpriseLoading, setSurpriseLoading] = useState(false);

  const searchAbortRef = useRef<AbortController | null>(null);
  const suggestAbortRef = useRef<AbortController | null>(null);

  const saveRecentSearch = useCallback((q: string) => {
    const clean = q.trim();
    if (clean.length < 2) return;
    setRecentSearches((prev) => {
      const next = [clean, ...prev.filter((x) => x.toLowerCase() !== clean.toLowerCase())].slice(0, 6);
      try {
        localStorage.setItem(RECENT_SEARCH_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const runSearch = useCallback(
    async (f: SearchFilters, append = false) => {
      searchAbortRef.current?.abort();
      const ctrl = new AbortController();
      searchAbortRef.current = ctrl;

      if (append) setLoadingMore(true);
      else setLoading(true);
      setError(null);

      try {
        const res = await luminaApi.search(f, ctrl.signal);
        setResults((prev) => (append ? [...prev, ...res.items] : res.items));
        setTotalResults(res.total);
        setHasMore(res.hasMore);
        setProvidersQueried(res.providersQueried);
        if (f.query && f.query.trim().length >= 2) {
          saveRecentSearch(f.query);
        }
      } catch (err: unknown) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setError(err instanceof Error ? err.message : 'Erro ao consultar os provedores.');
      } finally {
        setLoading(false);
        setLoadingMore(false);
      }
    },
    [saveRecentSearch],
  );

  // 250ms debounce with AbortController cancellation
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void runSearch({ ...filters, page: 1 }, false);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    filters.query,
    filters.mediaType,
    filters.genre,
    filters.language,
    filters.region,
    filters.mode,
    filters.releaseWindowDays,
    filters.providerId,
    filters.yearFrom,
    filters.yearTo,
    filters.minRating,
    filters.freeOnly,
    filters.adFreeOnly,
    filters.playableOnly,
    runSearch,
  ]);

  // Autocomplete suggestions (150ms debounce)
  useEffect(() => {
    const q = (filters.query || '').trim();
    if (q.length < 2) {
      setSuggestions([]);
      return;
    }
    const timer = window.setTimeout(() => {
      suggestAbortRef.current?.abort();
      const ctrl = new AbortController();
      suggestAbortRef.current = ctrl;
      luminaApi
        .getSearchSuggestions(q, filters.mode || 'full_catalog', ctrl.signal)
        .then((res) => setSuggestions(res.suggestions))
        .catch(() => {});
    }, 150);
    return () => window.clearTimeout(timer);
  }, [filters.query, filters.mode]);

  const handleLoadMore = () => {
    const nextPage = (filters.page || 1) + 1;
    setFilters((prev) => ({ ...prev, page: nextPage }));
    void runSearch({ ...filters, page: nextPage }, true);
  };

  const handleVoiceSearch = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionInstance;
      webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
    };
    const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!SpeechRec) {
      setError('Busca por voz não está disponível neste navegador.');
      return;
    }
    const recognition = new SpeechRec();
    recognition.lang = 'pt-BR';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;
    setListening(true);
    recognition.onresult = (e) => {
      const transcript = e.results[0]?.[0]?.transcript || '';
      if (transcript) {
        setFilters((prev) => ({ ...prev, query: transcript, page: 1 }));
      }
    };
    recognition.onerror = () => setListening(false);
    recognition.onend = () => setListening(false);
    recognition.start();
  };

  const handleSavePreset = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!presetName.trim()) return;
    await saveFilterPreset({
      name: presetName.trim(),
      query: filters.query || undefined,
      mediaType: filters.mediaType || 'all',
      genre: filters.genre || undefined,
      freeOnly: Boolean(filters.freeOnly),
      adFreeOnly: Boolean(filters.adFreeOnly),
      playableOnly: Boolean(filters.playableOnly || filters.mode === 'watch_now'),
      minRating: filters.minRating,
    });
    setPresetName('');
  };

  const runSurpriseMe = async () => {
    setSurpriseLoading(true);
    setError(null);
    try {
      const watchedIds = entries.filter((e) => e.watched).map((e) => e.mediaKey);
      const res = await luminaApi.getRecommendations({
        mood,
        maxMinutes,
        company,
        watchedIds,
        playableOnly: surprisePlayableOnly,
      });
      setSurpriseItems(res.items);
      setSurpriseReason(res.reason);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Falha ao gerar recomendações.');
    } finally {
      setSurpriseLoading(false);
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-6">
      {/* Header + Mode Switch */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Explorar & Buscar
          </h1>
          <p className="text-sm text-[#A8ADBD] mt-1">
            Busca instantânea com tolerância a acentos, erros de digitação e sinônimos PT/EN em todos os provedores.
          </p>
        </div>

        <div className="flex items-center gap-2 bg-[#141821] border border-[#282E3A] p-1 rounded-xl self-start">
          <button
            type="button"
            onClick={() => setTabMode('explore')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              tabMode === 'explore' ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
            }`}
          >
            <Search className="w-3.5 h-3.5" />
            Busca & Filtros
          </button>
          <button
            type="button"
            onClick={() => setTabMode('surprise')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              tabMode === 'surprise' ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
            }`}
          >
            <Sparkles className="w-3.5 h-3.5" />
            Surpreenda-me
          </button>
        </div>
      </div>

      {tabMode === 'explore' ? (
        <>
          {/* Prominent Watch Now vs Full Catalog Switch (Etapa 3) */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1.5 bg-[#0D1017] border border-[#282E3A] p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setFilters((p) => ({ ...p, mode: 'watch_now', playableOnly: true, page: 1 }))}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  filters.mode === 'watch_now'
                    ? 'bg-[#25D995] text-[#07080C]'
                    : 'text-[#A8ADBD] hover:text-white'
                }`}
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                Assistir agora
              </button>
              <button
                type="button"
                onClick={() => setFilters((p) => ({ ...p, mode: 'full_catalog', playableOnly: false, page: 1 }))}
                className={`inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                  filters.mode !== 'watch_now'
                    ? 'bg-[#7755FF] text-white'
                    : 'text-[#A8ADBD] hover:text-white'
                }`}
              >
                Catálogo completo
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs text-[#A8ADBD]">
              <span>Região:</span>
              {(['BR', 'US', 'GLOBAL'] as const).map((reg) => (
                <button
                  key={reg}
                  type="button"
                  onClick={() => {
                    setRegion(reg);
                    setFilters((p) => ({ ...p, region: reg, page: 1 }));
                  }}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-medium cursor-pointer ${
                    filters.region === reg
                      ? 'bg-[#7755FF]/20 border-[#7755FF] text-white'
                      : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
                  }`}
                >
                  {reg}
                </button>
              ))}
            </div>
          </div>

          {/* Search Bar with Instant Autocomplete */}
          <div className="flex flex-col sm:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-[#777F91] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={filters.query || ''}
                onFocus={() => setShowSuggestions(true)}
                onBlur={() => window.setTimeout(() => setShowSuggestions(false), 180)}
                onChange={(e) => {
                  setFilters((prev) => ({ ...prev, query: e.target.value, page: 1 }));
                  setShowSuggestions(true);
                }}
                placeholder="Buscar filmes, séries, animes, Sherlock, Sintel, noir, ficção científica..."
                className="w-full pl-11 pr-12 py-3 rounded-xl bg-[#141821] border border-[#282E3A] focus:border-[#7755FF] focus:outline-none text-sm text-white placeholder:text-[#777F91]"
              />
              <button
                type="button"
                title="Busca por voz"
                onClick={handleVoiceSearch}
                className={`absolute right-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg inline-flex items-center justify-center transition-colors cursor-pointer ${
                  listening ? 'bg-[#F05252] text-white animate-pulse' : 'text-[#A8ADBD] hover:text-white hover:bg-[#1B202B]'
                }`}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>

              {showSuggestions && (suggestions.length > 0 || (!filters.query && recentSearches.length > 0)) && (
                <div className="absolute left-0 right-0 top-full mt-1.5 z-30 rounded-xl bg-[#0D1017] border border-[#282E3A] shadow-2xl overflow-hidden">
                  {suggestions.length > 0 ? (
                    <div className="divide-y divide-[#282E3A]/50">
                      {suggestions.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onMouseDown={() => {
                            setFilters((prev) => ({ ...prev, query: s.title, page: 1 }));
                            setShowSuggestions(false);
                          }}
                          className="w-full px-4 py-2.5 flex items-center justify-between gap-3 text-left hover:bg-[#141821] cursor-pointer"
                        >
                          <div className="min-w-0">
                            <p className="text-sm text-white truncate">{s.title}</p>
                            <p className="text-[11px] text-[#777F91] truncate">
                              {s.mediaType} {s.year ? `· ${s.year}` : ''} · {s.providerName}
                            </p>
                          </div>
                          <span className={`text-[11px] font-medium shrink-0 ${s.isPlayable ? 'text-[#25D995]' : 'text-[#777F91]'}`}>
                            {s.isPlayable ? 'Assistir' : 'Catálogo'}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <div className="p-3 space-y-2">
                      <span className="text-[11px] text-[#777F91] block">Buscas recentes</span>
                      <div className="flex flex-wrap gap-1.5">
                        {recentSearches.map((term) => (
                          <button
                            key={term}
                            type="button"
                            onMouseDown={() => {
                              setFilters((prev) => ({ ...prev, query: term, page: 1 }));
                              setShowSuggestions(false);
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[#141821] border border-[#282E3A] text-xs text-white hover:border-[#7755FF] cursor-pointer"
                          >
                            {term}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowFilters((s) => !s)}
              className={`inline-flex items-center justify-center gap-2 px-4 py-3 rounded-xl border text-sm font-medium transition-colors cursor-pointer ${
                showFilters
                  ? 'bg-[#7755FF]/15 border-[#7755FF] text-[#A58AFF]'
                  : 'bg-[#141821] border-[#282E3A] text-white hover:border-[#A58AFF]'
              }`}
            >
              <Filter className="w-4 h-4" />
              Filtros
            </button>
          </div>

          {/* Combinable Filters Panel */}
          {showFilters && (
            <div className="p-5 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-4">
                <label className="space-y-1.5 text-xs">
                  <span className="text-[#A8ADBD] font-medium">Tipo de mídia</span>
                  <select
                    value={filters.mediaType || 'all'}
                    onChange={(e) => setFilters((p) => ({ ...p, mediaType: e.target.value as MediaType | 'all', page: 1 }))}
                    className="w-full px-3 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
                  >
                    <option value="all">Todos os tipos</option>
                    <option value="movie">Filmes</option>
                    <option value="series">Séries</option>
                    <option value="anime">Animes</option>
                    <option value="short">Curtas</option>
                  </select>
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="text-[#A8ADBD] font-medium">Gênero</span>
                  <select
                    value={filters.genre || ''}
                    onChange={(e) => setFilters((p) => ({ ...p, genre: e.target.value, page: 1 }))}
                    className="w-full px-3 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
                  >
                    <option value="">Qualquer gênero</option>
                    {GENRES.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="text-[#A8ADBD] font-medium">Provedor</span>
                  <select
                    value={filters.providerId || 'all'}
                    onChange={(e) => setFilters((p) => ({ ...p, providerId: e.target.value, page: 1 }))}
                    className="w-full px-3 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
                  >
                    {PROVIDERS.map((pr) => (
                      <option key={pr.id} value={pr.id}>
                        {pr.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1.5 text-xs">
                  <span className="text-[#A8ADBD] font-medium">Idioma / Janela</span>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={filters.language || ''}
                      onChange={(e) => setFilters((p) => ({ ...p, language: e.target.value, page: 1 }))}
                      className="w-full px-2 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-xs"
                    >
                      <option value="">Idioma</option>
                      <option value="pt">Português</option>
                      <option value="en">Inglês</option>
                      <option value="ja">Japonês</option>
                    </select>
                    <select
                      value={filters.releaseWindowDays || ''}
                      onChange={(e) =>
                        setFilters((p) => ({
                          ...p,
                          releaseWindowDays: e.target.value ? (Number(e.target.value) as 7 | 30 | 90) : undefined,
                          page: 1,
                        }))
                      }
                      className="w-full px-2 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-xs"
                    >
                      <option value="">Estreias</option>
                      <option value="7">7 dias</option>
                      <option value="30">30 dias</option>
                      <option value="90">90 dias</option>
                    </select>
                  </div>
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1.5 text-xs">
                    <span className="text-[#A8ADBD] font-medium">Ano mín.</span>
                    <input
                      type="number"
                      min={1900}
                      max={2030}
                      placeholder="1920"
                      value={filters.yearFrom || ''}
                      onChange={(e) =>
                        setFilters((p) => ({ ...p, yearFrom: e.target.value ? Number(e.target.value) : undefined, page: 1 }))
                      }
                      className="w-full px-3 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm tabular-nums"
                    />
                  </label>
                  <label className="space-y-1.5 text-xs">
                    <span className="text-[#A8ADBD] font-medium">Nota mín.</span>
                    <input
                      type="number"
                      min={1}
                      max={10}
                      step={0.5}
                      placeholder="7.0"
                      value={filters.minRating || ''}
                      onChange={(e) =>
                        setFilters((p) => ({ ...p, minRating: e.target.value ? Number(e.target.value) : undefined, page: 1 }))
                      }
                      className="w-full px-3 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm tabular-nums"
                    />
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setFilters((p) => ({ ...p, genre: '', page: 1 }))}
                  className={`px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                    !filters.genre
                      ? 'bg-[#7755FF] border-[#7755FF] text-white'
                      : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
                  }`}
                >
                  Todos os gêneros
                </button>
                {GENRES.map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setFilters((p) => ({ ...p, genre: p.genre === g ? '' : g, page: 1 }))}
                    className={`px-2.5 py-1 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      filters.genre === g
                        ? 'bg-[#7755FF] border-[#7755FF] text-white'
                        : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-4 pt-2 border-t border-[#282E3A]">
                <div className="flex flex-wrap items-center gap-4 text-xs text-[#A8ADBD]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(filters.playableOnly || filters.mode === 'watch_now')}
                      onChange={(e) =>
                        setFilters((p) => ({
                          ...p,
                          playableOnly: e.target.checked,
                          mode: e.target.checked ? 'watch_now' : 'full_catalog',
                          page: 1,
                        }))
                      }
                      className="accent-[#7755FF] w-4 h-4"
                    />
                    <span className="text-white font-medium">Apenas reproduzíveis agora</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(filters.freeOnly)}
                      onChange={(e) => setFilters((p) => ({ ...p, freeOnly: e.target.checked, page: 1 }))}
                      className="accent-[#7755FF] w-4 h-4"
                    />
                    <span>Gratuitos</span>
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(filters.adFreeOnly)}
                      onChange={(e) => setFilters((p) => ({ ...p, adFreeOnly: e.target.checked, page: 1 }))}
                      className="accent-[#7755FF] w-4 h-4"
                    />
                    <span>Sem anúncios (exclui incertos)</span>
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <form onSubmit={(e) => void handleSavePreset(e)} className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={presetName}
                      onChange={(e) => setPresetName(e.target.value)}
                      placeholder="Nome do filtro salvo..."
                      className="px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs text-white placeholder:text-[#777F91]"
                    />
                    <button
                      type="submit"
                      disabled={!presetName.trim()}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B202B] hover:bg-[#7755FF] text-xs text-white transition-colors disabled:opacity-40 cursor-pointer"
                    >
                      <BookmarkPlus className="w-3.5 h-3.5" />
                      Salvar filtro
                    </button>
                  </form>

                  <button
                    type="button"
                    onClick={() =>
                      setFilters({
                        query: '',
                        mediaType: 'all',
                        genre: '',
                        language: '',
                        region,
                        mode: 'full_catalog',
                        releaseWindowDays: undefined,
                        providerId: 'all',
                        freeOnly: false,
                        adFreeOnly: true,
                        playableOnly: false,
                        page: 1,
                        limit: 36,
                      })
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs text-[#A8ADBD] hover:text-white cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Limpar
                  </button>
                </div>
              </div>

              {savedFilters.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#282E3A]/60">
                  <span className="text-[11px] text-[#777F91]">Filtros salvos:</span>
                  {savedFilters.map((sf) => (
                    <div
                      key={sf.id}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#141821] border border-[#282E3A] pl-2.5 pr-1 py-1 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() =>
                          setFilters({
                            query: sf.query || '',
                            mediaType: (sf.mediaType as MediaType | 'all') || 'all',
                            genre: sf.genre || '',
                            freeOnly: sf.freeOnly,
                            adFreeOnly: sf.adFreeOnly,
                            playableOnly: sf.playableOnly,
                            mode: sf.playableOnly ? 'watch_now' : 'full_catalog',
                            minRating: sf.minRating,
                            providerId: 'all',
                            region,
                            page: 1,
                            limit: 36,
                          })
                        }
                        className="text-white hover:text-[#A58AFF] cursor-pointer"
                      >
                        {sf.name}
                      </button>
                      <button
                        type="button"
                        aria-label={`Remover filtro ${sf.name}`}
                        onClick={() => void removeFilterPreset(sf.id)}
                        className="p-1 text-[#777F91] hover:text-[#F05252] cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Results Summary */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#777F91] tabular-nums">
            <span>
              {loading
                ? 'Consultando provedores ativos...'
                : `Exibindo ${results.length} de ${totalResults} títulos encontrados`}
              {providersQueried.length > 0 && ` · Fontes: ${providersQueried.join(', ')}`}
            </span>
          </div>

          {error && (
            <div className="p-4 rounded-xl bg-[#F05252]/10 border border-[#F05252]/40 text-sm text-[#F05252]">
              {error}
            </div>
          )}

          {loading ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-6 gap-4">
              {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="aspect-[2/3] rounded-xl bg-[#141821] border border-[#282E3A] animate-pulse" />
              ))}
            </div>
          ) : results.length === 0 ? (
            <div className="py-16 text-center rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-2">
              <p className="font-display text-base font-semibold text-white">Nenhum título encontrado com estes filtros</p>
              <p className="text-xs text-[#777F91]">
                Tente alternar para "Catálogo completo" ou remover um filtro restritivo.
              </p>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="flex flex-wrap gap-4">
                {results.map((item) => (
                  <MediaCard
                    key={item.id}
                    item={item}
                    variant="poster"
                    onOpenDetails={onOpenDetails}
                    onQuickPlay={onQuickPlay}
                  />
                ))}
              </div>
              {hasMore && (
                <div className="flex justify-center">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={handleLoadMore}
                    className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-sm font-semibold text-white cursor-pointer disabled:opacity-50"
                  >
                    {loadingMore && <Loader2 className="w-4 h-4 animate-spin" />}
                    Carregar mais títulos
                  </button>
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <div className="space-y-6">
          <div className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-6">
            <div>
              <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
                <Sparkles className="w-5 h-5 text-[#A58AFF]" />
                Motor Local de Recomendações
              </h2>
              <p className="text-xs text-[#A8ADBD] mt-1">
                Seleciona títulos reais do catálogo ativo combinando humor, tempo disponível e seu histórico sem depender de API paga.
              </p>
            </div>

            <div className="space-y-3">
              <p className="text-xs font-semibold text-white">Qual clima você procura agora?</p>
              <div className="flex flex-wrap gap-2">
                {MOODS.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setMood(m.id)}
                    className={`px-3.5 py-2 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                      mood === m.id
                        ? 'bg-[#7755FF] border-[#7755FF] text-white'
                        : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <label className="space-y-1.5 text-xs">
                <span className="text-[#A8ADBD] font-medium">Tempo máximo disponível</span>
                <select
                  value={maxMinutes}
                  onChange={(e) => setMaxMinutes(Number(e.target.value))}
                  className="w-full px-3 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
                >
                  <option value={30}>Até 30 min (curta/episódio)</option>
                  <option value={60}>Até 1 hora</option>
                  <option value={120}>Até 2 horas</option>
                  <option value={240}>Qualquer duração</option>
                </select>
              </label>

              <label className="space-y-1.5 text-xs">
                <span className="text-[#A8ADBD] font-medium">Companhia</span>
                <select
                  value={company}
                  onChange={(e) => setCompany(e.target.value as NonNullable<RecommendationRequest['company']>)}
                  className="w-full px-3 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
                >
                  <option value="solo">Sozinho(a)</option>
                  <option value="couple">Em casal</option>
                  <option value="family">Em família</option>
                  <option value="friends">Com amigos (Watch Party)</option>
                </select>
              </label>

              <div className="flex items-end">
                <label className="inline-flex items-center gap-2 text-xs text-white pb-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={surprisePlayableOnly}
                    onChange={(e) => setSurprisePlayableOnly(e.target.checked)}
                    className="accent-[#7755FF] w-4 h-4"
                  />
                  Somente com reprodução direta imediata
                </label>
              </div>
            </div>

            <button
              type="button"
              disabled={surpriseLoading}
              onClick={() => void runSurpriseMe()}
              className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white font-display text-sm font-semibold transition-colors cursor-pointer disabled:opacity-50"
            >
              {surpriseLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
              Me recomendar agora
            </button>
          </div>

          {surpriseReason && <p className="text-sm text-[#A58AFF] font-medium">{surpriseReason}</p>}

          {surpriseItems.length > 0 && (
            <div className="flex flex-wrap gap-4">
              {surpriseItems.map((item) => (
                <MediaCard
                  key={item.id}
                  item={item}
                  variant="poster"
                  onOpenDetails={onOpenDetails}
                  onQuickPlay={onQuickPlay}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
