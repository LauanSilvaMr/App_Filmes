import React from 'react';
import { Bell, Bookmark, Check, Heart, Info, Play } from 'lucide-react';
import type { MediaItem } from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { prefetcher } from '../lib/prefetcher.ts';
import { MediaImage } from './MediaImage.tsx';

interface MediaCardProps {
  item: MediaItem;
  variant?: 'poster' | 'backdrop' | 'top10' | 'continue';
  rank?: number;
  progressPercent?: number;
  onOpenDetails: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
}

const TYPE_LABEL: Record<MediaItem['mediaType'], string> = {
  movie: 'Filme',
  series: 'Série',
  anime: 'Anime',
  documentary: 'Doc',
  short: 'Curta',
  live: 'Ao Vivo',
  trailer: 'Trailer',
};

const RELEASE_MODALITY_LABEL: Record<NonNullable<MediaItem['releaseType']>, string> = {
  theatrical: 'Cinema',
  digital: 'Digital',
  broadcast: 'TV/Web',
  archive: 'Acervo aberto',
  upcoming: 'Em breve',
};

export const MediaCard: React.FC<MediaCardProps> = ({
  item,
  variant = 'poster',
  rank,
  progressPercent,
  onOpenDetails,
  onQuickPlay,
}) => {
  const { getEntryForMedia, toggleWatchlist, toggleFavorite, hasReminder, toggleReminder } = useLumina();
  const entry = getEntryForMedia(item.id);
  const inWatchlist = entry?.inWatchlist ?? false;
  const isFavorite = entry?.isFavorite ?? false;
  const watched = entry?.watched ?? false;
  const reminded = hasReminder(item.id);

  const computedProgress =
    typeof progressPercent === 'number'
      ? progressPercent
      : entry && entry.durationSeconds > 0
        ? Math.min(100, Math.round((entry.progressSeconds / entry.durationSeconds) * 100))
        : 0;

  const isHorizontal = variant === 'backdrop' || variant === 'continue';
  const aspectClass = isHorizontal ? 'aspect-video' : 'aspect-[2/3]';
  const widthClass =
    variant === 'top10'
      ? 'w-[176px] sm:w-[196px]'
      : isHorizontal
        ? 'w-[272px] sm:w-[310px]'
        : 'w-[154px] sm:w-[184px]';

  // Clear Etapa 3 status & action differentiation (never misleading)
  let statusText = `Catálogo · ${item.providerName}`;
  let statusColor = 'text-[#777F91]';
  if (item.isUpcoming) {
    statusText = item.releaseDate && !item.releaseDateUncertain
      ? `Em breve · ${item.releaseDate}`
      : 'Em breve · Data a confirmar';
    statusColor = 'text-[#F5B942] font-medium';
  } else if (item.isPlayable) {
    if (item.episodeBadge) {
      statusText = `Assistir · ${item.episodeBadge}`;
    } else if (item.isCompleteSeries && item.availableEpisodes) {
      statusText = `Assistir · ${item.availableEpisodes} eps completos`;
    } else if (item.isFree && !item.hasAds && !item.hasUnknownAds) {
      statusText = 'Assistir · Gratuito sem anúncios';
    } else {
      statusText = 'Assistir agora';
    }
    statusColor = 'text-[#25D995] font-medium';
  } else if (item.hasTrailer) {
    statusText = `Trailer · ${item.providerName}`;
    statusColor = 'text-[#A58AFF]';
  } else if (item.episodeBadge) {
    statusText = `${item.episodeBadge} · ${item.releaseDate || item.providerName}`;
    statusColor = 'text-[#A8ADBD]';
  } else if (item.releaseType && item.releaseDate) {
    statusText = `${RELEASE_MODALITY_LABEL[item.releaseType]} · ${item.releaseDate}`;
    statusColor = 'text-[#A8ADBD]';
  }

  return (
    <div
      className={`group relative shrink-0 ${widthClass} flex items-end`}
      onMouseEnter={() => prefetcher.prefetchMediaDetails(item.id)}
    >
      {variant === 'top10' && typeof rank === 'number' && (
        <span
          className="font-display font-extrabold text-[74px] sm:text-[88px] leading-none tracking-tighter text-[#1B202B] select-none -mr-4 z-0 tabular-nums"
          style={{ WebkitTextStroke: '1.5px #282E3A' }}
          aria-hidden="true"
        >
          {rank}
        </span>
      )}

      <div
        role="button"
        tabIndex={0}
        onClick={() => onOpenDetails(item)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onOpenDetails(item);
          }
        }}
        className="relative z-10 w-full rounded-xl overflow-hidden bg-[#141821] border border-[#282E3A]/80 cursor-pointer transition-transform duration-200 ease-out group-hover:scale-[1.03] group-hover:border-[#7755FF]/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7755FF]"
      >
        <div className={`relative w-full ${aspectClass} overflow-hidden bg-[#0D1017]`}>
          <MediaImage
            src={isHorizontal ? item.backdropUrl || item.thumbnailUrl || item.posterUrl : item.posterUrl || item.thumbnailUrl}
            alt={item.title}
            fallbackTitle={item.title}
            fallbackSubtitle={item.providerName}
            className="w-full h-full transition-transform duration-300 group-hover:scale-105"
          />

          <div className="absolute inset-0 bg-gradient-to-t from-[#07080C] via-[#07080C]/25 to-transparent opacity-80 group-hover:opacity-95 transition-opacity duration-200" />

          {computedProgress > 1 && (
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-[#282E3A]/90">
              <div
                className="h-full bg-[#7755FF]"
                style={{ width: `${Math.min(100, Math.max(4, computedProgress))}%` }}
              />
            </div>
          )}

          {/* Hover quick action overlay */}
          <div className="absolute inset-x-0 bottom-0 p-3 flex flex-col gap-2 opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200">
            <div className="flex items-center gap-1.5">
              {item.isPlayable && !item.isUpcoming && onQuickPlay ? (
                <button
                  type="button"
                  title="Assistir agora"
                  onClick={(e) => {
                    e.stopPropagation();
                    onQuickPlay(item);
                  }}
                  className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white transition-colors"
                >
                  <Play className="w-4 h-4 fill-current" />
                </button>
              ) : (
                <button
                  type="button"
                  title={reminded ? 'Remover aviso de disponibilidade' : 'Avisar quando disponível'}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleReminder(item);
                  }}
                  className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors ${
                    reminded
                      ? 'bg-[#F5B942]/20 border-[#F5B942] text-[#F5B942]'
                      : 'bg-[#141821]/90 border-[#282E3A] text-white hover:border-[#F5B942]'
                  }`}
                >
                  <Bell className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                title={inWatchlist ? 'Remover da Minha Lista' : 'Adicionar à Minha Lista'}
                onClick={(e) => {
                  e.stopPropagation();
                  void toggleWatchlist(item);
                }}
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors ${
                  inWatchlist
                    ? 'bg-[#7755FF]/20 border-[#7755FF] text-[#A58AFF]'
                    : 'bg-[#141821]/90 border-[#282E3A] text-white hover:border-[#A58AFF]'
                }`}
              >
                {inWatchlist ? <Check className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
              </button>
              <button
                type="button"
                title={isFavorite ? 'Remover dos Favoritos' : 'Favoritar'}
                onClick={(e) => {
                  e.stopPropagation();
                  void toggleFavorite(item);
                }}
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border transition-colors ${
                  isFavorite
                    ? 'bg-[#F05252]/20 border-[#F05252] text-[#F05252]'
                    : 'bg-[#141821]/90 border-[#282E3A] text-white hover:border-[#A58AFF]'
                }`}
              >
                <Heart className={`w-4 h-4 ${isFavorite ? 'fill-current' : ''}`} />
              </button>
              <button
                type="button"
                title="Mais informações"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenDetails(item);
                }}
                className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#141821]/90 border border-[#282E3A] text-white hover:border-[#A58AFF] transition-colors ml-auto"
              >
                <Info className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* Clean unboxed typographic metadata */}
        <div className="p-3 space-y-1">
          <h3 className="font-display text-[13px] sm:text-sm font-semibold text-white truncate leading-snug">
            {item.title}
          </h3>
          <div className="flex items-center gap-1.5 text-[11px] text-[#A8ADBD] truncate tabular-nums">
            <span>{TYPE_LABEL[item.mediaType]}</span>
            {item.year && (
              <>
                <span aria-hidden="true">·</span>
                <span>{item.year}</span>
              </>
            )}
            {typeof item.rating === 'number' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#F5B942] font-medium">★ {item.rating.toFixed(1)}</span>
              </>
            )}
            {watched && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#25D995]">Assistido</span>
              </>
            )}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] truncate tabular-nums">
            <span className={statusColor}>{statusText}</span>
          </div>
        </div>
      </div>
    </div>
  );
};
