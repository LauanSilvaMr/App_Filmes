import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Bell,
  BellRing,
  CalendarClock,
  CheckCircle2,
  Clock,
  ExternalLink,
  Flame,
  Loader2,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import type { MediaItem, ReleasesFeedResponse, ReleasesSection } from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { luminaApi } from '../lib/api.ts';
import { CarouselRow } from './CarouselRow.tsx';

interface ReleasesViewProps {
  onOpenDetails: (item: MediaItem) => void;
  onQuickPlay: (item: MediaItem) => void;
}

const SECTION_SHORT_LABELS: Record<ReleasesSection['id'], string> = {
  in_theaters_br: 'Nos cinemas BR',
  streaming_this_week: 'No streaming',
  coming_soon: 'Em breve',
  new_episodes: 'Novos episódios',
  series_premieres: 'Estreias de séries',
  most_anticipated: 'Mais aguardados',
  simkl_trending: 'Em alta no Simkl',
  season_animes: 'Animes da temporada',
  leaving_soon: 'Saindo do catálogo',
};

function safeExternalHref(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

export const ReleasesView: React.FC<ReleasesViewProps> = ({ onOpenDetails, onQuickPlay }) => {
  const { region, watchAlerts, removeWatchAlert, checkWatchAlertsNow } = useLumina();
  const [feed, setFeed] = useState<ReleasesFeedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeSectionId, setActiveSectionId] = useState<string>('all');
  const [checkingAlerts, setCheckingAlerts] = useState(false);

  const loadFeed = useCallback(
    async (bypass = false) => {
      if (bypass) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const relRes = await luminaApi.getReleases(region || 'BR', bypass);
        setFeed(relRes);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Falha ao carregar lançamentos.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [region],
  );

  useEffect(() => {
    void loadFeed(false);
  }, [loadFeed]);

  const handleCheckAlertsNow = async () => {
    setCheckingAlerts(true);
    try {
      await checkWatchAlertsNow();
    } finally {
      setCheckingAlerts(false);
    }
  };

  const handleDeleteAlert = async (alertId: string) => {
    try {
      await removeWatchAlert(alertId);
    } catch {
      // non-fatal
    }
  };

  const visibleSections =
    feed?.sections.filter((sec) => activeSectionId === 'all' || sec.id === activeSectionId) || [];

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-8">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#282E3A] pb-6">
        <div className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#A58AFF]">
            <Flame className="w-4 h-4" />
            <span>Módulo Lançamentos · Região {feed?.region || region || 'BR'}</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
            Lançamentos, Estreias & Calendário
          </h1>
          <p className="text-sm text-[#A8ADBD] max-w-2xl">
            Cartaz nos cinemas BR, chegadas da semana no streaming, contagem regressiva de estreias, novos episódios, animes da temporada e tendências via TMDB, Trakt, Simkl, Watchmode, Streaming Availability, TVMaze e AniList.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {feed?.generatedAt && (
            <span className="text-[11px] text-[#777F91] tabular-nums">
              Atualizado às {new Date(feed.generatedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
            </span>
          )}
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void loadFeed(true)}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[#A58AFF]' : ''}`} />
            Atualizar agora
          </button>
        </div>
      </div>

      {/* Streaming Alerts Panel ("Me avise quando chegar ao streaming") */}
      {watchAlerts.length > 0 && (
        <section className="p-5 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <BellRing className="w-4 h-4 text-[#F5B942]" />
              <div>
                <h2 className="font-display text-sm font-bold text-white">
                  Seus alertas de chegada ao streaming ({watchAlerts.length})
                </h2>
                <p className="text-xs text-[#777F91]">
                  Verificados automaticamente no job diário nos provedores oficiais do Brasil.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={checkingAlerts}
              onClick={() => void handleCheckAlertsNow()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-white cursor-pointer disabled:opacity-50"
            >
              {checkingAlerts ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Bell className="w-3.5 h-3.5 text-[#A58AFF]" />}
              Verificar agora
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {watchAlerts.map((al) => (
              <div
                key={al.id}
                className={`p-3.5 rounded-xl border flex items-start justify-between gap-3 ${
                  al.status === 'available'
                    ? 'bg-[#25D995]/10 border-[#25D995]/40'
                    : 'bg-[#141821] border-[#282E3A]'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex items-center gap-1.5">
                    {al.status === 'available' ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#25D995] shrink-0" />
                    ) : (
                      <Clock className="w-3.5 h-3.5 text-[#F5B942] shrink-0" />
                    )}
                    <p className="text-xs font-semibold text-white truncate">{al.title}</p>
                  </div>
                  <p className="text-[11px] text-[#A8ADBD]">
                    {al.status === 'available'
                      ? 'Disponível no streaming BR!'
                      : `Monitorando região ${al.region}`}
                  </p>
                  {al.matchedProviders && al.matchedProviders.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {al.matchedProviders.slice(0, 3).map((wp, idx) => {
                        const href = safeExternalHref(wp.deeplink);
                        return href ? (
                          <a
                            key={`${wp.name}-${idx}`}
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0D1017] border border-[#25D995]/40 text-[10px] font-medium text-[#25D995] hover:underline"
                          >
                            {wp.name}
                            <ExternalLink className="w-2.5 h-2.5" />
                          </a>
                        ) : (
                          <span
                            key={`${wp.name}-${idx}`}
                            className="px-2 py-0.5 rounded bg-[#0D1017] text-[10px] text-[#25D995]"
                          >
                            {wp.name}
                          </span>
                        );
                      })}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  title="Remover alerta"
                  onClick={() => void handleDeleteAlert(al.id)}
                  className="p-1.5 rounded-lg text-[#777F91] hover:text-[#F05252] hover:bg-[#0D1017] cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Section Filter Tabs */}
      {feed && (
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1">
          <button
            type="button"
            onClick={() => setActiveSectionId('all')}
            className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
              activeSectionId === 'all'
                ? 'bg-[#7755FF] text-white'
                : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
            }`}
          >
            Todas as seções ({feed.sections.length})
          </button>
          {feed.sections.map((sec) => (
            <button
              key={sec.id}
              type="button"
              onClick={() => setActiveSectionId(sec.id)}
              className={`px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                activeSectionId === sec.id
                  ? 'bg-[#7755FF] text-white'
                  : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
              }`}
            >
              {SECTION_SHORT_LABELS[sec.id]} ({sec.items.length})
            </button>
          ))}
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-[#F05252]/10 border border-[#F05252]/40 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 text-sm text-[#F05252]">
            <AlertCircle className="w-5 h-5 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => void loadFeed(true)}
            className="px-3.5 py-1.5 rounded-lg bg-[#141821] text-xs font-semibold text-white cursor-pointer"
          >
            Tentar novamente
          </button>
        </div>
      )}

      {loading ? (
        <div className="space-y-8">
          {[1, 2, 3].map((row) => (
            <div key={row} className="space-y-3">
              <div className="h-6 w-64 rounded bg-[#141821] animate-pulse" />
              <div className="flex gap-4 overflow-hidden">
                {[1, 2, 3, 4, 5, 6].map((c) => (
                  <div
                    key={c}
                    className="w-[172px] shrink-0 aspect-[2/3] rounded-xl bg-[#141821] border border-[#282E3A] animate-pulse"
                  />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="space-y-10 -mx-5 sm:-mx-10">
          {visibleSections.map((sec) =>
            sec.items.length === 0 ? (
              <section key={sec.id} className="px-5 sm:px-10 space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
                  <div>
                    <h2 className="font-display text-lg sm:text-xl font-bold text-white tracking-tight flex items-center gap-2">
                      {sec.id === 'coming_soon' && <CalendarClock className="w-5 h-5 text-[#F5B942]" />}
                      {sec.id === 'simkl_trending' && <Flame className="w-5 h-5 text-[#A58AFF]" />}
                      <span>{sec.title}</span>
                    </h2>
                    <p className="text-xs text-[#A8ADBD] mt-0.5">{sec.subtitle}</p>
                  </div>
                  <span className="text-[11px] text-[#777F91] shrink-0">Fonte: {sec.sourceAttribution}</span>
                </div>
                <div className="p-5 rounded-xl bg-[#0D1017] border border-[#282E3A] text-xs text-[#A8ADBD]">
                  {sec.emptyHint || 'Nenhum título disponível nesta seção no momento.'}
                </div>
              </section>
            ) : (
              <CarouselRow
                key={sec.id}
                title={sec.title}
                subtitle={sec.subtitle}
                items={sec.items}
                variant={sec.id === 'simkl_trending' ? 'top10' : sec.id === 'new_episodes' ? 'backdrop' : 'poster'}
                headerExtra={<span className="text-[11px] text-[#777F91] hidden sm:inline">Fonte: {sec.sourceAttribution}</span>}
                onOpenDetails={onOpenDetails}
                onQuickPlay={onQuickPlay}
              />
            ),
          )}
        </div>
      )}
    </div>
  );
};
