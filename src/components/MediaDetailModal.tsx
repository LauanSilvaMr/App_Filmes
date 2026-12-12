import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Bookmark,
  Check,
  CheckCircle,
  ChevronDown,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  Heart,
  Layers,
  Link2,
  Loader2,
  Play,
  RefreshCw,
  Share2,
  ShieldCheck,
  Star,
  Trash2,
  Users,
  X,
  AlertTriangle,
} from 'lucide-react';
import type { EpisodeItem, MediaDetails, MediaItem, ResolvedSource, TrailerItem, WatchProviderOffer } from '../shared/types.ts';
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
    getWatchAlert,
    toggleWatchAlert,
  } = useLumina();

  const [details, setDetails] = useState<MediaDetails | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<DetailTab>('overview');
  const [selectedSeasonNum, setSelectedSeasonNum] = useState<number>(1);
  const [showSourceModal, setShowSourceModal] = useState(false);
  const [copiedShare, setCopiedShare] = useState(false);
  const [creatingParty, setCreatingParty] = useState(false);
  const [alertBusy, setAlertBusy] = useState(false);
  const [showCustomPlayerBox, setShowCustomPlayerBox] = useState(false);
  const [customStreamUrl, setCustomStreamUrl] = useState('');
  const [customStreamError, setCustomStreamError] = useState<string | null>(null);
  const [savedCustomUrl, setSavedCustomUrl] = useState<string | null>(() => {
    try {
      const raw = localStorage.getItem('lumina_custom_streams_v1');
      if (!raw) return null;
      const map = JSON.parse(raw) as Record<string, string>;
      return typeof map[mediaId] === 'string' ? map[mediaId] : null;
    } catch {
      return null;
    }
  });

  const streamingAlert = getWatchAlert(mediaId) || null;

  const buildDirectResolvedSource = (
    url: string,
    label: string,
    providerLabel: string,
  ): ResolvedSource => {
    const lower = url.toLowerCase();
    const format: 'hls' | 'dash' | 'webm' | 'mp4' = lower.includes('.m3u8')
      ? 'hls'
      : lower.includes('.mpd')
        ? 'dash'
        : lower.includes('.webm')
          ? 'webm'
          : 'mp4';
    return {
      id: `custom:${mediaId}:${Date.now()}`,
      providerId: 'personal_library',
      providerName: providerLabel,
      editionName: label,
      playbackType: format === 'hls' ? 'hls' : 'personal',
      format,
      codec: format === 'webm' ? 'VP9/Opus' : 'H.264/AAC',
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
        name: 'Fonte pessoal autorizada do usuário',
        allowsDirectPlay: true,
        allowsDownload: false,
        hasAds: false,
        verified: true,
      },
      indicators: ['recommended', 'personal_library', 'direct_play'],
      variants: [
        {
          url,
          format,
          resolution: 1080,
          label: format.toUpperCase(),
        },
      ],
      score: {
        total: 100,
        stability: 100,
        quality: 100,
        language: 100,
        speed: 100,
        subtitles: 80,
        compatibility: 100,
      },
      validatedAt: new Date().toISOString(),
    };
  };

  const buildTrailerSource = (trailer: TrailerItem): ResolvedSource => ({
    id: `trailer:${trailer.id}`,
    providerId: 'youtube',
    providerName: `${trailer.site} (Trailer oficial)`,
    editionName: trailer.name || 'Trailer oficial',
    playbackType: 'embed',
    format: 'embed',
    codec: 'Embed oficial',
    bestResolution: 1080,
    language: trailer.language || 'en',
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
      name: 'Embed oficial autorizado (YouTube / KinoCheck)',
      allowsDirectPlay: true,
      allowsDownload: false,
      hasAds: false,
      verified: true,
    },
    indicators: ['recommended', 'best_quality'],
    variants: [
      {
        url: trailer.embedUrl,
        format: 'embed',
        resolution: 1080,
        label: 'Trailer HD',
      },
    ],
    score: {
      total: 92,
      stability: 95,
      quality: 95,
      language: 85,
      speed: 95,
      subtitles: 80,
      compatibility: 95,
    },
    validatedAt: new Date().toISOString(),
  });

  const handlePlayCustomUrl = (rawUrl: string) => {
    if (!details) return;
    const clean = rawUrl.trim();
    const safe = safeHref(clean);
    if (!safe) {
      setCustomStreamError('Informe uma URL válida começando com https:// ou http:// (MP4, WebM, HLS .m3u8 ou DASH .mpd).');
      return;
    }
    setCustomStreamError(null);
    try {
      const existingRaw = localStorage.getItem('lumina_custom_streams_v1');
      const map = existingRaw ? (JSON.parse(existingRaw) as Record<string, string>) : {};
      map[details.id] = safe;
      localStorage.setItem('lumina_custom_streams_v1', JSON.stringify(map));
      setSavedCustomUrl(safe);
    } catch {
      // ignore localStorage errors
    }
    const src = buildDirectResolvedSource(safe, 'Stream próprio vinculado', 'Minha Fonte Direta');
    onStartPlayback(details, src);
  };

  const handlePlayLocalFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !details) return;
    const objectUrl = URL.createObjectURL(file);
    const src = buildDirectResolvedSource(objectUrl, file.name, 'Arquivo Local');
    onStartPlayback(details, src);
  };

  const handleRemoveSavedCustomUrl = () => {
    try {
      const existingRaw = localStorage.getItem('lumina_custom_streams_v1');
      if (existingRaw) {
        const map = JSON.parse(existingRaw) as Record<string, string>;
        delete map[mediaId];
        localStorage.setItem('lumina_custom_streams_v1', JSON.stringify(map));
      }
    } catch {
      // ignore
    }
    setSavedCustomUrl(null);
  };

  const safeHref = (raw?: string): string | undefined => {
    if (!raw) return undefined;
    try {
      const parsed = new URL(raw);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : undefined;
    } catch {
      return undefined;
    }
  };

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

  const handleToggleStreamingAlert = async () => {
    if (!details || alertBusy) return;
    setAlertBusy(true);
    try {
      const next = await toggleWatchAlert(details);
      if (next && !hasReminder(details.id)) toggleReminder(details);
      if (!next && hasReminder(details.id)) toggleReminder(details);
    } catch {
      toggleReminder(details);
    } finally {
      setAlertBusy(false);
    }
  };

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
                {/* Action Bar — In-App Playback First (Full Legal Video, Saved Personal Stream, Local File/URL, or Official Trailer in Player) */}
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
                          ? 'Continuar assistindo no App'
                          : details.seasons?.[0]?.episodes?.[0]?.isPlayable
                            ? 'Assistir T01E01 no App'
                            : 'Assistir agora no App'}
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
                      {savedCustomUrl && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => handlePlayCustomUrl(savedCustomUrl)}
                            className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#25D995] hover:bg-[#1FC485] text-[#07080C] font-display text-sm font-bold transition-colors cursor-pointer"
                          >
                            <Play className="w-4 h-4 fill-current" />
                            Assistir no App (sua fonte)
                          </button>
                          <button
                            type="button"
                            title="Desvincular minha fonte salva"
                            onClick={handleRemoveSavedCustomUrl}
                            className="p-3 rounded-lg bg-[#141821] border border-[#282E3A] text-[#777F91] hover:text-[#F05252] cursor-pointer"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}

                      {details.trailers.length > 0 && (
                        <button
                          type="button"
                          onClick={() => onStartPlayback(details, buildTrailerSource(details.trailers[0]))}
                          className="inline-flex items-center gap-2 px-6 py-3 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white font-display text-sm font-semibold transition-colors cursor-pointer"
                        >
                          <Play className="w-4 h-4 fill-current" />
                          Assistir Trailer no Player
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setShowCustomPlayerBox((prev) => !prev)}
                        className={`inline-flex items-center gap-2 px-4 py-3 rounded-lg border text-sm font-semibold transition-colors cursor-pointer ${
                          showCustomPlayerBox
                            ? 'bg-[#7755FF]/20 border-[#7755FF] text-[#A58AFF]'
                            : details.trailers.length === 0 && !savedCustomUrl
                              ? 'bg-[#7755FF] border-[#7755FF] hover:bg-[#6644EE] text-white'
                              : 'bg-[#141821] border-[#282E3A] hover:border-[#7755FF] text-white'
                        }`}
                      >
                        <FolderOpen className="w-4 h-4" />
                        Assistir meu vídeo / link no App
                      </button>

                      <button
                        type="button"
                        disabled={alertBusy}
                        onClick={() => void handleToggleStreamingAlert()}
                        className={`inline-flex items-center gap-2 px-4 py-3 rounded-lg border text-sm font-medium transition-colors cursor-pointer disabled:opacity-60 ${
                          streamingAlert?.status === 'available'
                            ? 'bg-[#25D995]/15 border-[#25D995] text-[#25D995]'
                            : streamingAlert || hasReminder(details.id)
                              ? 'bg-[#F5B942]/15 border-[#F5B942] text-[#F5B942]'
                              : 'bg-[#141821] border-[#282E3A] hover:border-[#F5B942] text-[#A8ADBD] hover:text-white'
                        }`}
                      >
                        <Bell className="w-4 h-4" />
                        {streamingAlert?.status === 'available'
                          ? 'Chegou ao streaming BR!'
                          : streamingAlert || hasReminder(details.id)
                            ? 'Alerta ativo'
                            : 'Me avise'}
                      </button>

                      {showCustomPlayerBox && (
                        <div className="w-full p-4 rounded-xl bg-[#141821] border border-[#7755FF]/50 space-y-3">
                          <div className="flex items-center justify-between gap-2">
                            <p className="font-display text-xs font-bold text-white">
                              Reproduzir diretamente no player interno do LUMINA PLAY
                            </p>
                            <span className="text-[11px] text-[#25D995]">MP4 · WebM · HLS (.m3u8) · DASH (.mpd)</span>
                          </div>
                          <div className="flex flex-col sm:flex-row gap-2">
                            <div className="relative flex-1">
                              <Link2 className="w-4 h-4 text-[#777F91] absolute left-3 top-1/2 -translate-y-1/2" />
                              <input
                                type="url"
                                value={customStreamUrl}
                                onChange={(e) => setCustomStreamUrl(e.target.value)}
                                placeholder="Cole sua URL autorizada (https://.../video.mp4 ou .m3u8)..."
                                className="w-full pl-9 pr-3 py-2.5 rounded-lg bg-[#0D1017] border border-[#282E3A] focus:border-[#7755FF] focus:outline-none text-xs text-white placeholder:text-[#777F91]"
                              />
                            </div>
                            <button
                              type="button"
                              onClick={() => handlePlayCustomUrl(customStreamUrl)}
                              disabled={!customStreamUrl.trim()}
                              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-xs font-semibold text-white cursor-pointer disabled:opacity-40 shrink-0"
                            >
                              <Play className="w-3.5 h-3.5 fill-current" />
                              Reproduzir no App
                            </button>
                            <label className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-[#0D1017] border border-[#282E3A] hover:border-[#25D995] text-xs font-semibold text-[#25D995] cursor-pointer shrink-0">
                              <FolderOpen className="w-3.5 h-3.5" />
                              Abrir arquivo local
                              <input
                                type="file"
                                accept="video/*,.mp4,.webm,.mkv,.m4v,.mov"
                                onChange={handlePlayLocalFile}
                                className="hidden"
                              />
                            </label>
                          </div>
                          {customStreamError && <p className="text-xs text-[#F05252]">{customStreamError}</p>}
                          <p className="text-[11px] text-[#777F91]">
                            Seu vídeo abre diretamente no player do aplicativo com legendas, melhoria de imagem, controle de velocidade e Watch Party.
                          </p>
                        </div>
                      )}

                      <div className="w-full px-4 py-2 rounded-lg bg-[#141821]/80 border border-[#282E3A] text-xs text-[#A8ADBD]">
                        <span className="text-[#A58AFF] font-semibold">
                          {details.isUpcoming
                            ? `Estreia futura${details.releaseDate && !details.releaseDateUncertain ? ` (${details.releaseDate})` : ' (data a confirmar)'}`
                            : 'Título comercial de catálogo'}
                        </span>
                        {' · '}
                        Reproduza o trailer oficial ou abra seu próprio arquivo/link autorizado diretamente no player do app. Para filmes e séries completos grátis, ative o filtro <strong className="text-[#25D995]">Assistir no App</strong> na tela inicial.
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
                    <div className="lg:col-span-2 space-y-5">
                      {/* Aggregated Ratings (MDBList / OMDb) */}
                      {details.ratings &&
                        (details.ratings.imdb || details.ratings.rt || details.ratings.metacritic || details.ratings.letterboxd) && (
                          <div className="flex flex-wrap items-center gap-2.5">
                            {details.ratings.imdb && (
                              <div className="px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs tabular-nums">
                                <span className="text-[#777F91] mr-1.5">IMDb</span>
                                <span className="text-[#F5B942] font-bold">{details.ratings.imdb.toFixed(1)}/10</span>
                              </div>
                            )}
                            {details.ratings.rt && (
                              <div className="px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs tabular-nums">
                                <span className="text-[#777F91] mr-1.5">Rotten Tomatoes</span>
                                <span className="text-[#25D995] font-bold">{details.ratings.rt}%</span>
                              </div>
                            )}
                            {details.ratings.metacritic && (
                              <div className="px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs tabular-nums">
                                <span className="text-[#777F91] mr-1.5">Metacritic</span>
                                <span className="text-white font-bold">{details.ratings.metacritic}/100</span>
                              </div>
                            )}
                            {details.ratings.letterboxd && (
                              <div className="px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs tabular-nums">
                                <span className="text-[#777F91] mr-1.5">Letterboxd</span>
                                <span className="text-[#A58AFF] font-bold">{details.ratings.letterboxd.toFixed(1)}/5</span>
                              </div>
                            )}
                          </div>
                        )}

                      {/* Release Dates BR */}
                      {details.releaseDates &&
                        (details.releaseDates.theatricalBR ||
                          details.releaseDates.digitalBR ||
                          details.releaseDates.streamingBR ||
                          details.releaseDates.tvBR) && (
                          <div className="flex flex-wrap items-center gap-3 p-3.5 rounded-xl bg-[#141821] border border-[#282E3A] text-xs tabular-nums">
                            <span className="text-white font-semibold">Datas no Brasil:</span>
                            {details.releaseDates.theatricalBR && (
                              <span className="text-[#A8ADBD]">
                                Cinema: <strong className="text-white">{details.releaseDates.theatricalBR}</strong>
                              </span>
                            )}
                            {details.releaseDates.digitalBR && (
                              <span className="text-[#A8ADBD]">
                                Digital: <strong className="text-white">{details.releaseDates.digitalBR}</strong>
                              </span>
                            )}
                            {details.releaseDates.streamingBR && (
                              <span className="text-[#A8ADBD]">
                                Streaming: <strong className="text-[#25D995]">{details.releaseDates.streamingBR}</strong>
                              </span>
                            )}
                            {details.releaseDates.tvBR && (
                              <span className="text-[#A8ADBD]">
                                TV: <strong className="text-white">{details.releaseDates.tvBR}</strong>
                              </span>
                            )}
                          </div>
                        )}

                      <p className="text-sm sm:text-[15px] text-[#A8ADBD] leading-relaxed">{details.synopsis}</p>

                      {/* Secondary collapsible external services reference (optional) */}
                      {(() => {
                        const offers: WatchProviderOffer[] =
                          details.watchProviders && details.watchProviders.length > 0
                            ? details.watchProviders
                            : (details.externalWatchProviders || []).map((wp) => ({
                                name: wp.name,
                                type: wp.type,
                                deeplink: wp.url,
                                region: 'BR',
                              }));
                        if (offers.length === 0) return null;
                        const OFFER_LABEL: Record<WatchProviderOffer['type'], string> = {
                          flatrate: 'Assinatura',
                          free: 'Grátis',
                          ads: 'Com anúncios',
                          rent: 'Aluguel',
                          buy: 'Compra',
                        };
                        return (
                          <details className="rounded-xl bg-[#141821]/70 border border-[#282E3A] p-3.5 group">
                            <summary className="flex items-center justify-between gap-2 text-xs font-semibold text-[#A8ADBD] hover:text-white cursor-pointer list-none">
                              <span>Referência externa (opcional · {offers.length} serviços no BR)</span>
                              <ChevronDown className="w-4 h-4 text-[#777F91] transition-transform group-open:rotate-180" />
                            </summary>
                            <div className="flex flex-wrap gap-2 pt-3">
                              {offers.map((wp, i) => {
                                const href = safeHref(wp.deeplink) || safeHref(details.sourceUrl);
                                const content = (
                                  <>
                                    {wp.logo && (
                                      <img
                                        src={wp.logo}
                                        alt={wp.name}
                                        className="w-5 h-5 rounded object-cover shrink-0"
                                        onError={(e) => {
                                          (e.currentTarget as HTMLImageElement).style.display = 'none';
                                        }}
                                      />
                                    )}
                                    <span className="font-medium text-white">{wp.name}</span>
                                    <span className="text-[10px] text-[#A58AFF]">· {OFFER_LABEL[wp.type]}</span>
                                    {href && <ExternalLink className="w-3 h-3 text-[#777F91]" />}
                                  </>
                                );
                                return href ? (
                                  <a
                                    key={`${wp.name}-${wp.type}-${i}`}
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0D1017] border border-[#282E3A] hover:border-[#7755FF] text-xs transition-colors"
                                  >
                                    {content}
                                  </a>
                                ) : (
                                  <span
                                    key={`${wp.name}-${wp.type}-${i}`}
                                    className="inline-flex items-center gap-2 px-3 py-2 rounded-lg bg-[#0D1017] border border-[#282E3A] text-xs"
                                  >
                                    {content}
                                  </span>
                                );
                              })}
                            </div>
                          </details>
                        );
                      })()}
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
                      Atribuições obrigatórias: Este produto usa a API do TMDB, mas não é endossado nem certificado pelo TMDB · Dados de onde assistir fornecidos por JustWatch (via TMDB), Watchmode.com e Streaming Availability · Calendários e tendências por Simkl e Trakt · Trailers oficiais por KinoCheck e YouTube · Notas agregadas via MDBList e OMDb · Sinopses complementares via Wikipédia PT (CC BY-SA 4.0) · Acervos de vídeo legal via Internet Archive, Library of Congress (National Screening Room), Europeana, PeerTube e Vimeo Creative Commons · Metadados abertos via TVMaze, AniList, Jikan, Kitsu, Shikimori, Anime Offline DB, Cinemeta, Wikidata, Ancine e IMDb Datasets (uso não comercial).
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
