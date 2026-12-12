import React, { useRef } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { MediaItem } from '../shared/types.ts';
import { MediaCard } from './MediaCard.tsx';

interface CarouselRowProps {
  title: string;
  subtitle?: string;
  items: MediaItem[];
  variant?: 'poster' | 'backdrop' | 'top10' | 'continue';
  totalAvailable?: number;
  hasMore?: boolean;
  headerExtra?: React.ReactNode;
  onViewAll?: () => void;
  onOpenDetails: (item: MediaItem) => void;
  onQuickPlay?: (item: MediaItem) => void;
}

export const CarouselRow: React.FC<CarouselRowProps> = ({
  title,
  subtitle,
  items,
  variant = 'poster',
  totalAvailable,
  hasMore,
  headerExtra,
  onViewAll,
  onOpenDetails,
  onQuickPlay,
}) => {
  const scrollerRef = useRef<HTMLDivElement>(null);

  if (items.length === 0) return null;

  const scrollByDir = (dir: -1 | 1) => {
    const el = scrollerRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * Math.max(320, el.clientWidth * 0.78), behavior: 'smooth' });
  };

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3 px-4 sm:px-8">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-lg sm:text-xl font-bold text-zinc-900 dark:text-zinc-50 tracking-tight truncate">
              {title}
            </h2>
            {headerExtra}
          </div>
          {subtitle && (
            <p className="text-xs sm:text-[13px] text-zinc-500 dark:text-zinc-400 mt-0.5 truncate">{subtitle}</p>
          )}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {onViewAll && (hasMore || (totalAvailable && totalAvailable > items.length)) && (
            <button
              type="button"
              onClick={onViewAll}
              className="px-3 py-1.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 hover:border-[#006FEE] text-xs font-medium text-[#006FEE] dark:text-[#60A5FA] transition-colors cursor-pointer whitespace-nowrap tabular-nums"
            >
              Ver todos ({totalAvailable || items.length})
            </button>
          )}
          <div className="hidden sm:flex items-center gap-1.5">
            <button
              type="button"
              aria-label={`Rolar ${title} para esquerda`}
              onClick={() => scrollByDir(-1)}
              className="w-8 h-8 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-[#006FEE] dark:hover:text-white hover:border-[#006FEE] inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              aria-label={`Rolar ${title} para direita`}
              onClick={() => scrollByDir(1)}
              className="w-8 h-8 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 text-zinc-600 dark:text-zinc-300 hover:text-[#006FEE] dark:hover:text-white hover:border-[#006FEE] inline-flex items-center justify-center transition-colors cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>

      <div
        ref={scrollerRef}
        className="flex gap-4 overflow-x-auto no-scrollbar px-4 sm:px-8 py-1.5 scroll-smooth"
      >
        {items.map((item, idx) => (
          <MediaCard
            key={item.id}
            item={item}
            variant={variant}
            rank={variant === 'top10' ? idx + 1 : undefined}
            onOpenDetails={onOpenDetails}
            onQuickPlay={onQuickPlay}
          />
        ))}
      </div>
    </section>
  );
};
