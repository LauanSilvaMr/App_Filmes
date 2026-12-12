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
  fullWidth?: boolean;
  onOpenDetails: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
}

const TYPE_LABEL: Record<MediaItem['mediaType'], string> = {
  movie: 'Filme',
  series: 'Série',
  anime: 'Anime',
  short: 'Curta',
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
  fullWidth = false,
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
  const widthClass = fullWidth
    ? 'w-full'
    : variant === 'top10'
      ? 'w-[172px] sm:w-[194px]'
      : isHorizontal
        ? 'w-[272px] sm:w-[310px]'
        : 'w-[152px] sm:w-[180px]';

  let statusText = `Catálogo · ${item.providerName}`;
  let statusColor = 'text-zinc-500 dark:text-zinc-400';
  if (item.leavingDate) {
    statusText = `Sai em ${item.leavingDate}${item.leavingService ? ` · ${item.leavingService}` : ''}`;
    statusColor = 'text-red-600 dark:text-red-400 font-medium';
  } else if (item.isUpcoming) {
    if (typeof item.countdownDays === 'number' && item.countdownDays >= 0) {
      statusText = item.countdownDays === 0 ? 'Estreia hoje' : `Em ${item.countdownDays} ${item.countdownDays === 1 ? 'dia' : 'dias'}`;
    } else {
      statusText =
        item.releaseDate && !item.releaseDateUncertain
          ? `Em breve · ${item.releaseDate}`
          : 'Em breve · Data a confirmar';
    }
    statusColor = 'text-amber-600 dark:text-[#F5A524] font-medium';
  } else if (item.isPlayable) {
    if (item.episodeBadge) {
      statusText = `Assistir · ${item.episodeBadge}`;
    } else if (item.isCompleteSeries && item.availableEpisodes) {
      statusText = `Assistir · ${item.availableEpisodes} eps completos`;
    } else if (item.isFree && !item.hasAds && !item.hasUnknownAds) {
      statusText = 'Assistir no App · Gratuito';
    } else {
      statusText = 'Assistir no App';
    }
    statusColor = 'text-emerald-600 dark:text-emerald-400 font-medium';
  } else if (item.hasTrailer) {
    statusText = `Trailer no App · ${item.providerName}`;
    statusColor = 'text-[#006FEE] dark:text-[#60A5FA]';
  } else if (item.episodeBadge) {
    statusText = `${item.episodeBadge} · ${item.releaseDate || item.providerName}`;
    statusColor = 'text-zinc-600 dark:text-zinc-400';
  } else if (item.releaseType && item.releaseDate) {
    statusText = `${RELEASE_MODALITY_LABEL[item.releaseType]} · ${item.releaseDate}`;
    statusColor = 'text-zinc-600 dark:text-zinc-400';
  }

  const canDirectPlay = ((item.isPlayable && !item.isUpcoming) || item.hasTrailer || item.mediaType === 'trailer') && Boolean(onQuickPlay);

  return (
    <div
      className={`group relative ${fullWidth ? 'w-full' : 'shrink-0'} ${widthClass} flex items-end`}
      onMouseEnter={() => prefetcher.prefetchMediaDetails(item.id)}
    >
      {variant === 'top10' && typeof rank === 'number' && (
        <span
          className="font-display font-extrabold text-[72px] sm:text-[84px] leading-none tracking-tighter text-zinc-200 dark:text-zinc-900 select-none -mr-4 z-0 tabular-nums"
          style={{ WebkitTextStroke: '1.5px var(--lumina-border)' }}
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
        className="relative z-10 w-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#006FEE] rounded-xl"
      >
        {/* Edge-to-edge poster container (Cinextma style) */}
        <div
          className={`relative w-full ${aspectClass} rounded-xl overflow-hidden bg-zinc-200 dark:bg-zinc-900 border border-zinc-200/80 dark:border-zinc-800/80 transition-transform duration-200 ease-out group-hover:scale-[1.03] group-hover:border-[#006FEE]/70`}
        >
          <MediaImage
            src={isHorizontal ? item.backdropUrl || item.thumbnailUrl || item.posterUrl : item.posterUrl || item.thumbnailUrl}
            alt={item.title}
            fallbackTitle={item.title}
            fallbackSubtitle={item.providerName}
            className="w-full h-full transition-transform duration-300 group-hover:scale-105"
          />

          <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/20 to-transparent opacity-60 group-hover:opacity-95 transition-opacity duration-200" />

          {computedProgress > 1 && (
            <div className="absolute bottom-0 left-0 right-0 h-1 bg-zinc-700/80">
              <div
                className="h-full bg-[#006FEE]"
                style={{ width: `${Math.min(100, Math.max(4, computedProgress))}%` }}
              />
            </div>
          )}

          {/* Hover quick action controls */}
          <div className="absolute inset-x-0 bottom-0 p-2.5 flex items-center gap-1.5 opacity-0 translate-y-1 group-hover:opacity-100 group-hover:translate-y-0 transition-all duration-200">
            {canDirectPlay && onQuickPlay ? (
              <button
                type="button"
                title={item.isPlayable ? 'Assistir agora no App' : 'Assistir trailer no App'}
                onClick={(e) => {
                  e.stopPropagation();
                  onQuickPlay(item);
                }}
                className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-[#006FEE] hover:bg-[#005BC4] text-white shadow-md transition-colors cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
              </button>
            ) : (
              <button
                type="button"
                title={reminded ? 'Remover aviso de disponibilidade' : 'Avisar quando disponível'}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleReminder(item);
                }}
                className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border backdrop-blur-md transition-colors cursor-pointer ${
                  reminded
                    ? 'bg-[#F5A524]/20 border-[#F5A524] text-[#F5A524]'
                    : 'bg-black/60 border-white/20 text-white hover:border-[#F5A524]'
                }`}
              >
                <Bell className="w-3.5 h-3.5" />
              </button>
            )}
            <button
              type="button"
              title={inWatchlist ? 'Remover da Minha Lista' : 'Adicionar à Minha Lista'}
              onClick={(e) => {
                e.stopPropagation();
                void toggleWatchlist(item);
              }}
              className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border backdrop-blur-md transition-colors cursor-pointer ${
                inWatchlist
                  ? 'bg-[#006FEE]/25 border-[#60A5FA] text-[#60A5FA]'
                  : 'bg-black/60 border-white/20 text-white hover:border-[#60A5FA]'
              }`}
            >
              {inWatchlist ? <Check className="w-3.5 h-3.5" /> : <Bookmark className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              title={isFavorite ? 'Remover dos Favoritos' : 'Favoritar'}
              onClick={(e) => {
                e.stopPropagation();
                void toggleFavorite(item);
              }}
              className={`inline-flex items-center justify-center w-8 h-8 rounded-lg border backdrop-blur-md transition-colors cursor-pointer ${
                isFavorite
                  ? 'bg-rose-500/25 border-rose-400 text-rose-400'
                  : 'bg-black/60 border-white/20 text-white hover:border-rose-400'
              }`}
            >
              <Heart className={`w-3.5 h-3.5 ${isFavorite ? 'fill-current' : ''}`} />
            </button>
            <button
              type="button"
              title="Mais informações"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDetails(item);
              }}
              className="inline-flex items-center justify-center w-8 h-8 rounded-lg bg-black/60 border border-white/20 backdrop-blur-md text-white hover:border-[#60A5FA] transition-colors ml-auto cursor-pointer"
            >
              <Info className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Clean unboxed typographic metadata outside image frame */}
        <div className="pt-2.5 px-0.5 space-y-0.5">
          <h3 className="font-display text-[13px] sm:text-sm font-semibold text-zinc-900 dark:text-zinc-100 truncate leading-snug group-hover:text-[#006FEE] dark:group-hover:text-[#60A5FA] transition-colors">
            {item.title}
          </h3>
          <div className="flex items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400 truncate tabular-nums">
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
                <span className="text-amber-600 dark:text-[#F5A524] font-semibold">★ {item.rating.toFixed(1)}</span>
              </>
            )}
            {watched && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-emerald-600 dark:text-emerald-400">Assistido</span>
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
