import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Bookmark,
  Check,
  CheckCircle,
  Download,
  ExternalLink,
  Film,
  Heart,
  Layers,
  Loader2,
  Play,
  RefreshCw,
  Share2,
  ShieldCheck,
  Star,
  Users,
  X,
  AlertTriangle,
} from 'lucide-react';
import type { EpisodeItem, MediaDetails, MediaItem, ResolvedSource } from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { luminaApi } from '../lib/api.ts';
import { MediaCard } from './MediaCard.tsx';
import { MediaImage } from './MediaImage.tsx';
import { SourceSelectorModal } from './SourceSelectorModal.tsx';

interface MediaDetailModalProps {
  mediaId: string;
  initialItem?: MediaItem;
  onClose: () => void;
  onOpenOther: (item: MediaItem) => void;
  onStartPlayback: (details: MediaDetails, source: ResolvedSource, watchPartyCode?: string, episode?: EpisodeItem) => void;
}

type DetailTab = 'overview' | 'episodes' | 'sources' | 'cast' | 'trailers' | 'license' | 'similar';

export const MediaDetailModal: React.FC<MediaDetailModalProps> = ({
  mediaId,
  initialItem,
  onClose,
  onOpenOther,
  onStartPlayback,
}) => {
  const {
    activeProfile,
    sourceWeights,
    setSourceWeights,
    getEntryForMedia,
    toggleWatchlist,
    toggleFavorite,
    toggleWatched,
    rateMedia,
    hasReminder,
    toggleReminder,
  } = useLumina();

  const [details, setDetails] = useState<MediaDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [selectedSeasonNum, setSelectedSeasonNum] = useState<number>(1);
  const [showSourceModal, setShowSourceModal] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [creatingParty, setCreatingParty] = useState(false);

  const loadDetails = useCallback(
    async (bypassCache = false) => {
      setLoading(true);
      setError(null);
      try {
        const data = await luminaApi.getMediaDetails(mediaId, sourceWeights, activeProfile.preferredAudio, bypassCache);
        setDetails(data);
        if (data.seasons && data.seasons.length > 0) {
          setSelectedSeasonNum(data.seasons[0].seasonNumber);
        }
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Não foi possível carregar os detalhes deste título.');
      } finally {
        setLoading(false);
      }
    },
    [mediaId, sourceWeights, activeProfile.preferredAudio],
  );

  useEffect(() => {
    void loadDetails();
  }, [loadDetails]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const displayItem = details || initialItem;
  const entry = displayItem ? getEntryForMedia(displayItem.id) : undefined;
  const recommendedSource = details?.sources[0];
  const hasProgress = (entry?.progressSeconds ?? 0) > 15;

  const handleShare = () => {
    const shareUrl = `${window.location.origin}/?media=${encodeURIComponent(mediaId)}`;
    void navigator.clipboard?.writeText(shareUrl);
    setCopiedShare(true);
    setTimeout(() => setCopiedShare(false), 2000);
  };

  const handleWatchParty = async () => {
    if (!details || !recommendedSource) return;
    setCreatingParty(true);
    try {
      const created = await luminaApi.createWatchParty(details.id, details.title, activeProfile.name);
      onStartPlayback(details, recommendedSource, created.roomCode);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Não foi possível criar sala Watch Party.');
    } finally {
      setCreatingParty(false);
    }
  };

  const selectedSeason = details?.seasons?.find((s) => s.seasonNumber === selectedSeasonNum) || details?.seasons?.[0];

  return (
    <div className="fixed inset-0 z-40 bg-black/85 backdrop-blur-sm overflow-y-auto lumina-scroll">
      <div className="min-h-screen flex items-start justify-center p-0 sm:p-6">
        <div className="relative w-full max-w-5xl bg-[#0D1017] sm:border sm:border-[#282E3A] sm:rounded-2xl overflow-hidden shadow-2xl my-0 sm:my-4">
          {/* Close button */}
          <button
            type="button"
            aria-label="Fechar detalhes"
            onClick={onClose}
            className="fixed sm:absolute top-4 right-4 z-30 w-10 h-10 rounded-full bg-[#07080C]/85 border border-[#282E3A] text-white hover:border-[#7755FF] inline-flex items-center justify-center transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>

          {/* Hero Backdrop */}
          <div className="relative h-[300px] sm:h-[380px] bg-[#07080C] overflow-hidden">
            <MediaImage
              src={displayItem?.backdropUrl || displayItem?.posterUrl}
              alt={displayItem?.title || 'Detalhes'}
              className="w-full h-full object-cover opacity-55"
            />
            <div className="absolute inset-0 bg-gradient-to-t from-[#0D1017] via-[#0D1017]/50 to-transparent" />

            <div className="absolute inset-x-0 bottom-0 p-6 sm:p-8 flex flex-col sm:flex-row gap-6 items-start sm:items-end">
              <div className="hidden sm:block w-36 aspect-[2/3] rounded-xl overflow-hidden border border-[#282E3A] bg-[#141821] shrink-0 shadow-xl">
                <MediaImage
                  src={displayItem?.posterUrl || displayItem?.thumbnailUrl}
                  alt={displayItem?.title || ''}
                  className="w-full h-full"
                />
              </div>
              <div className="space-y-2.5 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#A8ADBD] tabular-nums">
                  <span className="text-[#A58AFF] font-semibold">{displayItem?.providerName}</span>
                  {displayItem?.year && (
                    <>
                      <span>·</span>
                      <span>{displayItem.year}</span>
                    </>
                  )}
                  {displayItem?.durationMinutes && (
                    <>
                      <span>·</span>
                      <span>{displayItem.durationMinutes} min</span>
                    </>
                  )}
                  {typeof displayItem?.rating === 'number' && (
                    <>
                      <span>·</span>
                      <span className="text-[#F5B942] font-semibold">
                        ★ {displayItem.rating.toFixed(1)} {displayItem.ratingSource ? `(${displayItem.ratingSource})` : ''}
                      </span>
                    </>
                  )}
                  {details?.ageRating && (
                    <>
                      <span>·</span>
                      <span>{details.ageRating}</span>
                    </>
                  )}
                </div>

                {displayItem?.publicDomainVerified && (
                  <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-[#25D995]/15 border border-[#25D995]/40 text-[11px] font-semibold text-[#25D995]">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Domínio Público verificado (Wikidata)
                  </div>
                )}

                {displayItem?.logoUrl ? (
                  <div className="space-y-1">
                    <img
                      src={displayItem.logoUrl}
                      alt={displayItem.title}
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                      className="max-h-20 sm:max-h-24 w-auto object-contain drop-shadow-lg"
                    />
                    <h1 className="font-display text-lg sm:text-xl font-bold text-white/90 tracking-tight leading-tight">
                      {displayItem.title}
                    </h1>
                  </div>
                ) : (
                  <h1 className="font-display text-2xl sm:text-4xl font-extrabold text-white tracking-tight leading-tight">
                    {displayItem?.title || 'Carregando...'}
                  </h1>
                )}

                {(displayItem?.originalTitle && displayItem.originalTitle !== displayItem.title) || displayItem?.romanizedTitle ? (
                  <p className="text-xs text-[#777F91]">
                    {[displayItem.romanizedTitle, displayItem.originalTitle !== displayItem.title ? displayItem.originalTitle : null]
                      .filter(Boolean)
                      .join(' · ')}
                  </p>
                ) : null}

                {displayItem && displayItem.genres.length > 0 && (
                  <p className="text-xs text-[#A8ADBD]">{displayItem.genres.join(' · ')}</p>
                )}
              </div>
            </div>
          </div>

          {/* Content body */}
          <div className="p-6 sm:p-8 space-y-6">
            {loading && (
              <div className="flex items-center gap-3 py-8 text-sm text-[#A8ADBD]">
                <Loader2 className="w-5 h-5 animate-spin text-[#7755FF]" />
                Resolvendo metadados, licenças e fontes reproduzíveis...
              </div>
            )}

            {error && (
              <div className="p-4 rounded-xl bg-[#F05252]/10 border border-[#F05252]/40 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 text-sm text-[#F05252]">
                  <AlertTriangle className="w-5 h-5 shrink-0" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void loadDetails()}
                  className="px-3 py-1.5 rounded-lg bg-[#141821] text-xs font-medium text-white cursor-pointer"
                >
                  Tentar novamente
                </button>
              </div>
            )}

            {details && (
              <>
                {/* Action Bar — strictly distinguishes Assistir, Trailer, Avisar quando disponível e Abrir no provedor */}
                <div className="flex flex-wrap items-center gap-2.5">
                  {details.isPlayable && recommendedSource && !details.isUpcoming ? (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          const firstPlayableEp = details.seasons?.[0]?.episodes?.find((ep) => ep.isPlayable && ep.sources?.[0]);
                          if (firstPlayableEp && firstPlayableEp.sources?.[0]) {
                            onStartPlayback(details, firstPlayableEp.sources[0], undefined, firstPlayableEp);
                          } else {
                            onStartPlayback(details, recommendedSource);
                          }
                        }}
                        className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white font-display text-sm font-semibold transition-colors cursor-pointer"
                      >
                        <Play className="w-4 h-4 fill-current" />
                        {hasProgress
                          ? 'Continuar assistindo'
                          : details.seasons?.[0]?.episodes?.[0]?.isPlayable
                            ? 'Assistir T01E01'
                            : 'Assistir agora'}
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowSourceModal(true)}
                        className="inline-flex items-center gap-2 px-4 py-3 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-sm font-medium text-white transition-colors cursor-pointer"
                      >
                        <Layers className="w-4 h-4 text-[#A58AFF]" />
                        Fontes ({details.sources.length}) · {recommendedSource.bestResolution}p
                      </button>

                      <button
                        type="button"
                        disabled={creatingParty}
                        onClick={() => void handleWatchParty()}
                        className="inline-flex items-center gap-2 px-4 py-3 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-sm font-medium text-white transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {creatingParty ? <Loader2 className="w-4 h-4 animate-spin" /> : <Users className="w-4 h-4 text-[#A58AFF]" />}
                        Assistir Juntos
                      </button>

                      {recommendedSource.allowsDownload && recommendedSource.variants[0]?.format !== 'hls' && (
                        <a
                          href={recommendedSource.variants[0].url}
                          target="_blank"
                          rel="noopener noreferrer"
                          download
                          className="inline-flex items-center gap-2 px-4 py-3 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#25D995] text-sm font-medium text-[#25D995] transition-colors"
                        >
                          <Download className="w-4 h-4" />
                          Baixar (autorizado)
                        </a>
                      )}
                    </>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => toggleReminder(details)}
                        className={`inline-flex items-center gap-2 px-5 py-3 rounded-lg border text-sm font-semibold transition-colors cursor-pointer ${
                          hasReminder(details.id)
                            ? 'bg-[#F5B942]/15 border-[#F5B942] text-[#F5B942]'
                            : 'bg-[#7755FF] border-[#7755FF] hover:bg-[#6644EE] text-white'
                        }`}
                      >
                        <Bell className="w-4 h-4" />
                        {hasReminder(details.id) ? 'Alerta ativado' : 'Avisar quando disponível'}
                      </button>

                      {details.trailers.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('trailers')}
                          className="inline-flex items-center gap-2 px-4 py-3 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#A58AFF] text-sm font-medium text-white cursor-pointer"
                        >
                          <Film className="w-4 h-4 text-[#A58AFF]" />
                          Assistir ao trailer
                        </button>
                      )}

                      {details.sourceUrl && (
                        <a
                          href={details.sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-2 px-4 py-3 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#A58AFF] text-sm font-medium text-[#A8ADBD] hover:text-white"
                        >
                          <ExternalLink className="w-4 h-4" />
                          Abrir no provedor
                        </a>
                      )}

                      <div className="w-full px-4 py-2 rounded-lg bg-[#141821]/80 border border-[#282E3A] text-xs text-[#A8ADBD]">
                        <span className="text-[#F5B942] font-semibold">
                          {details.isUpcoming
                            ? `Estreia futura${details.releaseDate && !details.releaseDateUncertain ? ` (${details.releaseDate})` : ' (data a confirmar)'}`
                            : 'Sem fonte confirmada para reprodução direta'}
                        </span>
                        {' · '}
                        Você pode salvar na Minha Lista, ativar o alerta de disponibilidade ou conectar sua biblioteca pessoal Jellyfin.
                      </div>
                    </>
                  )}

                  <button
                    type="button"
                    title="Revalidar fontes"
                    onClick={() => void loadDetails(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-3 rounded-lg bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white text-sm transition-colors cursor-pointer"
                  >
                    <RefreshCw className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={() => void toggleWatchlist(details)}
                    className={`inline-flex items-center gap-2 px-4 py-3 rounded-lg border text-sm font-medium transition-colors cursor-pointer ${
                      entry?.inWatchlist
                        ? 'bg-[#7755FF]/15 border-[#7755FF] text-[#A58AFF]'
                        : 'bg-[#141821] border-[#282E3A] text-white hover:border-[#A58AFF]'
                    }`}
                  >
                    {entry?.inWatchlist ? <Check className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                    {entry?.inWatchlist ? 'Na Lista' : 'Minha Lista'}
                  </button>

                  <button
                    type="button"
                    onClick={() => void toggleFavorite(details)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-3 rounded-lg border text-sm font-medium transition-colors cursor-pointer ${
                      entry?.isFavorite
                        ? 'bg-[#F05252]/15 border-[#F05252] text-[#F05252]'
                        : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
                    }`}
                  >
                    <Heart className={`w-4 h-4 ${entry?.isFavorite ? 'fill-current' : ''}`} />
                  </button>

                  <button
                    type="button"
                    title="Marcar como assistido"
                    onClick={() => void toggleWatched(details)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-3 rounded-lg border text-sm font-medium transition-colors cursor-pointer ${
                      entry?.watched
                        ? 'bg-[#25D995]/15 border-[#25D995] text-[#25D995]'
                        : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
                    }`}
                  >
                    <CheckCircle className="w-4 h-4" />
                  </button>

                  <button
                    type="button"
                    onClick={handleShare}
                    className="inline-flex items-center gap-1.5 px-3.5 py-3 rounded-lg bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white text-sm transition-colors cursor-pointer"
                  >
                    <Share2 className="w-4 h-4" />
                    {copiedShare ? 'Link copiado' : 'Compartilhar'}
                  </button>
                </div>

                {/* User Rating Strip */}
                <div className="flex flex-wrap items-center gap-3 py-2 border-y border-[#282E3A]/70 text-xs text-[#A8ADBD]">
                  <span>Sua avaliação:</span>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((star) => (
                      <button
                        key={star}
                        type="button"
                        aria-label={`Avaliar com nota ${star}`}
                        onClick={() => void rateMedia(details, star)}
                        className={`p-1 rounded transition-colors cursor-pointer ${
                          (entry?.userRating || 0) >= star ? 'text-[#F5B942]' : 'text-[#282E3A] hover:text-[#A8ADBD]'
                        }`}
                      >
                        <Star className={`w-4 h-4 ${(entry?.userRating || 0) >= star ? 'fill-current' : ''}`} />
                      </button>
                    ))}
                  </div>
                  {entry?.userRating && (
                    <span className="text-white font-mono font-semibold tabular-nums">{entry.userRating}/10</span>
                  )}
                </div>

                {/* Tabs */}
                <div className="flex items-center gap-1 overflow-x-auto no-scrollbar border-b border-[#282E3A]">
                  {(
                    [
                      ['overview', 'Visão geral'],
                      ...(details.seasons && details.seasons.length > 0 ? [['episodes', `Episódios (${details.totalEpisodes || 0})`]] : []),
                      ['sources', `Fontes (${details.sources.length})`],
                      ...(details.cast.length > 0 ? [['cast', `Elenco (${details.cast.length})`]] : []),
                      ...(details.trailers.length > 0 ? [['trailers', `Trailers (${details.trailers.length})`]] : []),
                      ['license', 'Licença e Créditos'],
                      ...(details.similar.length > 0 ? [['similar', 'Similares']] : []),
                    ] as [DetailTab, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setActiveTab(id)}
                      className={`px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors cursor-pointer ${
                        activeTab === id
                          ? 'border-[#7755FF] text-white'
                          : 'border-transparent text-[#777F91] hover:text-[#A8ADBD]'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                {/* Tab Panels */}
                {activeTab === 'overview' && (
                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                    <div className="lg:col-span-2 space-y-4">
                      <p className="text-sm sm:text-[15px] text-[#A8ADBD] leading-relaxed">{details.synopsis}</p>
                      {details.externalWatchProviders && details.externalWatchProviders.length > 0 && (
                        <div className="space-y-2 pt-2">
                          <h3 className="font-display text-sm font-semibold text-white">Disponibilidade oficial externa</h3>
                          <div className="flex flex-wrap gap-2">
                            {details.externalWatchProviders.map((wp, i) => (
                              <a
                                key={`${wp.name}-${i}`}
                                href={wp.url || details.sourceUrl || '#'}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs text-white transition-colors"
                              >
                                {wp.name}
                                <ExternalLink className="w-3 h-3 text-[#777F91]" />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                    <div className="space-y-3 text-xs bg-[#141821] border border-[#282E3A] rounded-xl p-4">
                      {details.director && (
                        <div>
                          <span className="text-[#777F91] block">Direção / Criador</span>
                          <span className="text-white font-medium">{details.director}</span>
                        </div>
                      )}
                      {details.studios && details.studios.length > 0 && (
                        <div>
                          <span className="text-[#777F91] block">Estúdio / Acervo</span>
                          <span className="text-white font-medium">{details.studios.join(', ')}</span>
                        </div>
                      )}
                      {details.country && (
                        <div>
                          <span className="text-[#777F91] block">País</span>
                          <span className="text-white font-medium">{details.country}</span>
                        </div>
                      )}
                      {details.status && (
                        <div>
                          <span className="text-[#777F91] block">Situação</span>
                          <span className="text-white font-medium">{details.status}</span>
                        </div>
                      )}
                      {details.awards && (
                        <div>
                          <span className="text-[#777F91] block">Prêmios</span>
                          <span className="text-[#F5B942] font-medium">{details.awards}</span>
                        </div>
                      )}
                      <div>
                        <span className="text-[#777F91] block">Procedência dos dados</span>
                        <span className="text-white font-medium">{details.provenance.join(' · ')}</span>
                      </div>
                    </div>
                  </div>
                )}

                {activeTab === 'episodes' && details.seasons && (
                  <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2">
                      {details.seasons.map((s) => (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setSelectedSeasonNum(s.seasonNumber)}
                          className={`px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                            selectedSeason?.seasonNumber === s.seasonNumber
                              ? 'bg-[#7755FF] text-white'
                              : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
                          }`}
                        >
                          Temporada {s.seasonNumber} ({s.episodes.length})
                        </button>
                      ))}
                    </div>
                    <div className="space-y-2.5">
                      {(selectedSeason?.episodes || []).map((ep) => (
                        <div
                          key={ep.id}
                          className="flex flex-col sm:flex-row gap-4 p-3.5 rounded-xl bg-[#141821] border border-[#282E3A]"
                        >
                          <div className="w-full sm:w-44 aspect-video rounded-lg overflow-hidden bg-[#07080C] shrink-0">
                            <MediaImage src={ep.thumbnailUrl} alt={ep.title} className="w-full h-full" />
                          </div>
                          <div className="flex-1 min-w-0 space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <h4 className="font-display text-sm font-semibold text-white truncate">
                                E{String(ep.episodeNumber).padStart(2, '0')} · {ep.title}
                              </h4>
                              <span className="text-xs text-[#777F91] tabular-nums shrink-0">
                                {ep.durationMinutes ? `${ep.durationMinutes} min` : ''}
                              </span>
                            </div>
                            <p className="text-xs text-[#A8ADBD] line-clamp-2">{ep.synopsis}</p>
                            <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5">
                              <div className="flex items-center gap-2 text-[11px] text-[#777F91] tabular-nums">
                                {ep.airDate && <span>Estreia: {ep.airDate}</span>}
                                {typeof ep.rating === 'number' && (
                                  <>
                                    <span>·</span>
                                    <span className="text-[#F5B942]">★ {ep.rating.toFixed(1)}</span>
                                  </>
                                )}
                                <span>·</span>
                                <span className={ep.isPlayable ? 'text-[#25D995] font-medium' : ''}>
                                  {ep.isPlayable
                                    ? 'Disponível para assistir'
                                    : ep.isSpecial
                                      ? 'Episódio especial (ficha)'
                                      : `Ficha oficial ${details.providerName}`}
                                </span>
                              </div>
                              {ep.isPlayable && ep.sources?.[0] && (
                                <button
                                  type="button"
                                  onClick={() => onStartPlayback(details, ep.sources![0], undefined, ep)}
                                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer shrink-0"
                                >
                                  <Play className="w-3.5 h-3.5 fill-current" />
                                  Assistir episódio
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {activeTab === 'sources' && (
                  <div className="space-y-3">
                    {details.sources.length === 0 ? (
                      <p className="text-sm text-[#A8ADBD] py-4">
                        Nenhuma fonte de reprodução direta aberta foi validada para este título. Conecte seu servidor Jellyfin na aba Biblioteca para reproduzir arquivos particulares.
                      </p>
                    ) : (
                      details.sources.map((src) => (
                        <div
                          key={src.id}
                          className="p-4 rounded-xl bg-[#141821] border border-[#282E3A] flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                        >
                          <div className="space-y-1">
                            <p className="font-display text-sm font-bold text-white">
                              {src.providerName} · {src.editionName}
                            </p>
                            <p className="text-xs text-[#A8ADBD] tabular-nums">
                              {src.bestResolution}p · {src.format.toUpperCase()} · {src.codec} · Pontuação {src.score.total}/100 · {src.license.name}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => onStartPlayback(details, src)}
                            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer shrink-0"
                          >
                            <Play className="w-3.5 h-3.5 fill-current" />
                            Assistir nesta fonte
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {activeTab === 'cast' && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-6 gap-4">
                    {details.cast.map((person) => (
                      <div key={person.id} className="space-y-2">
                        <div className="aspect-[3/4] rounded-xl overflow-hidden bg-[#141821] border border-[#282E3A]">
                          <MediaImage src={person.imageUrl} alt={person.name} fallbackTitle={person.name} className="w-full h-full" />
                        </div>
                        <div>
                          <p className="text-xs font-semibold text-white truncate">{person.name}</p>
                          {(person.character || person.role) && (
                            <p className="text-[11px] text-[#777F91] truncate">{person.character || person.role}</p>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {activeTab === 'trailers' && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {details.trailers.map((tr) => (
                      <div key={tr.id} className="rounded-xl overflow-hidden bg-[#141821] border border-[#282E3A]">
                        <div className="aspect-video bg-black">
                          <iframe
                            src={tr.embedUrl}
                            title={tr.name}
                            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                            allowFullScreen
                            className="w-full h-full border-0"
                          />
                        </div>
                        <div className="p-3 flex items-center justify-between text-xs">
                          <span className="font-medium text-white truncate">{tr.name}</span>
                          <a href={tr.watchUrl} target="_blank" rel="noopener noreferrer" className="text-[#A58AFF] hover:underline shrink-0">
                            Abrir no {tr.site}
                          </a>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {activeTab === 'license' && (
                  <div className="p-5 rounded-xl bg-[#141821] border border-[#282E3A] space-y-3 text-sm">
                    <div className="flex items-center gap-2 text-[#25D995] font-display font-semibold">
                      <ShieldCheck className="w-5 h-5" />
                      Licença, Atribuição e Procedência
                    </div>
                    <p className="text-[#A8ADBD]">
                      <strong className="text-white">Licença:</strong> {details.license?.name || 'Metadados oficiais de API externa'}
                    </p>
                    {details.license?.attribution && (
                      <p className="text-[#A8ADBD]">
                        <strong className="text-white">Créditos:</strong> {details.license.attribution}
                      </p>
                    )}
                    <p className="text-[#A8ADBD]">
                      <strong className="text-white">Fontes de dados:</strong> {details.provenance.join(', ')}
                    </p>
                    <p className="text-xs text-[#777F91] leading-relaxed border-t border-[#282E3A] pt-3">
                      Atribuições obrigatórias: Este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB. Dados de disponibilidade de streaming por Watchmode.com. Trailers por KinoCheck. Tendências via Trakt. Metadados públicos complementares via TVMaze, AniList, Jikan, Kitsu, Shikimori, Cinemeta, Wikidata, Ancine e IMDb Datasets (uso não comercial).
                    </p>
                    {details.sourceUrl && (
                      <a
                        href={details.sourceUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 text-xs text-[#A58AFF] hover:underline"
                      >
                        Ver página oficial de origem
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>
                )}

                {activeTab === 'similar' && (
                  <div className="flex gap-4 overflow-x-auto no-scrollbar pb-2">
                    {details.similar.map((sim) => (
                      <MediaCard
                        key={sim.id}
                        item={sim}
                        onOpenDetails={(item) => onOpenOther(item)}
                      />
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      {showSourceModal && details && (
        <SourceSelectorModal
          title={details.title}
          sources={details.sources}
          weights={sourceWeights}
          onUpdateWeights={setSourceWeights}
          onRefresh={() => void loadDetails()}
          onSelectSource={(src) => {
            setShowSourceModal(false);
            onStartPlayback(details, src);
          }}
          onClose={() => setShowSourceModal(false)}
        />
      )}
    </div>
  );
};
