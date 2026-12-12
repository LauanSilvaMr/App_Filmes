import React, { useEffect, useState } from 'react';
import { Bookmark, Check, ChevronLeft, ChevronRight, Info, Play } from 'lucide-react';
import type { MediaItem } from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { MediaImage } from './MediaImage.tsx';

const FALLBACK_HERO_IMG = '/src/assets/images/lumina_hero_cinema_1797040811588.jpg';

interface HeroBannerProps {
  items: MediaItem[];
  loading?: boolean;
  onPlay: (item: MediaItem) => void;
  onOpenDetails: (item: MediaItem) => void;
}

export const HeroBanner: React.FC<HeroBannerProps> = ({ items, loading, onPlay, onOpenDetails }) => {
  const { ecoMode, getEntryForMedia, toggleWatchlist } = useLumina();
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (index >= items.length && items.length > 0) setIndex(0);
  }, [items.length, index]);

  useEffect(() => {
    if (ecoMode || items.length <= 1) return;
    const timer = setInterval(() => {
      setIndex((prev) => (prev + 1) % items.length);
    }, 9000);
    return () => clearInterval(timer);
  }, [ecoMode, items.length]);

  if (loading && items.length === 0) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-4">
        <section className="relative w-full h-[46vh] min-h-[360px] lg:h-[56vh] lg:max-h-[580px] rounded-2xl bg-zinc-200 dark:bg-zinc-900 overflow-hidden border border-zinc-200 dark:border-zinc-800">
          <img
            src={FALLBACK_HERO_IMG}
            alt="LUMINA PLAY Cinema"
            className="w-full h-full object-cover opacity-35"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
          <div className="absolute inset-0 px-6 sm:px-10 flex flex-col justify-end pb-10 space-y-4">
            <div className="h-4 w-48 rounded bg-white/15 animate-pulse" />
            <div className="h-11 w-2/3 max-w-xl rounded bg-white/15 animate-pulse" />
            <div className="h-4 w-full max-w-lg rounded bg-white/15 animate-pulse" />
            <div className="flex gap-3 pt-2">
              <div className="h-11 w-40 rounded-xl bg-white/15 animate-pulse" />
              <div className="h-11 w-32 rounded-xl bg-white/15 animate-pulse" />
            </div>
          </div>
        </section>
      </div>
    );
  }

  const current = items[index];
  if (!current) {
    return (
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-4">
        <section className="relative w-full h-[44vh] min-h-[340px] rounded-2xl bg-zinc-900 overflow-hidden border border-zinc-200 dark:border-zinc-800">
          <img
            src={FALLBACK_HERO_IMG}
            alt="LUMINA PLAY"
            className="w-full h-full object-cover opacity-55"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-black/90 via-black/45 to-transparent" />
          <div className="absolute inset-0 px-6 sm:px-10 flex flex-col justify-end pb-10">
            <p className="text-xs font-semibold text-[#60A5FA] tracking-wide">Streaming Audiovisual Aberto</p>
            <h1
              className="font-display text-3xl sm:text-5xl font-bold text-white mt-2 max-w-2xl"
              style={{ textWrap: 'balance' }}
            >
              Cinema aberto, catálogos globais e suas bibliotecas em um só lugar.
            </h1>
          </div>
        </section>
      </div>
    );
  }

  const entry = getEntryForMedia(current.id);
  const inWatchlist = entry?.inWatchlist ?? false;
  const hasProgress = (entry?.progressSeconds ?? 0) > 20;

  return (
    <div className="max-w-[1440px] mx-auto px-4 sm:px-8 pt-4">
      <section className="relative w-full h-[50vh] min-h-[400px] lg:h-[58vh] lg:max-h-[600px] rounded-2xl overflow-hidden bg-zinc-950 border border-zinc-200/80 dark:border-zinc-800/80 shadow-xl shadow-black/15 dark:shadow-black/40">
        {/* Panoramic cinema base + media backdrop */}
        <img
          src={FALLBACK_HERO_IMG}
          alt=""
          aria-hidden="true"
          className="absolute inset-0 w-full h-full object-cover opacity-30 scale-105"
        />
        {(current.backdropUrl || current.posterUrl) && (
          <MediaImage
            src={current.backdropUrl || current.posterUrl}
            alt={current.title}
            priority
            className="absolute inset-0 w-full h-full object-cover opacity-75 transition-opacity duration-500"
          />
        )}

        {/* Measured contrast scrims guaranteeing >= 4.5:1 legibility in both Dark and Light themes */}
        <div className="absolute inset-0 bg-gradient-to-r from-black/90 via-black/60 to-black/15" />
        <div className="absolute inset-0 bg-gradient-to-t from-black/95 via-black/30 to-black/25" />

        <div className="relative z-10 h-full px-6 sm:px-10 flex flex-col justify-end pb-7 sm:pb-10">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            <div className="max-w-2xl space-y-3.5">
              {/* Clean unboxed metadata line */}
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-[13px] font-medium text-zinc-300 tabular-nums">
                <span className="text-[#60A5FA] font-semibold">{current.providerName}</span>
                {current.year && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{current.year}</span>
                  </>
                )}
                {current.durationMinutes && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>{current.durationMinutes} min</span>
                  </>
                )}
                {current.qualityLabel && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-white font-semibold">{current.qualityLabel}</span>
                  </>
                )}
                {typeof current.rating === 'number' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-[#F5A524] font-semibold">★ {current.rating.toFixed(1)}</span>
                  </>
                )}
                {current.isPlayable && current.isFree && !current.hasAds && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-400">Gratuito no App</span>
                  </>
                )}
              </div>

              <h1
                className="font-display text-3xl sm:text-4xl lg:text-5xl font-extrabold tracking-tight text-white leading-[1.08]"
                style={{ textWrap: 'balance' }}
              >
                {current.title}
              </h1>

              {current.genres.length > 0 && (
                <p className="text-xs sm:text-sm text-zinc-300 font-medium">
                  {current.genres.slice(0, 4).join(' · ')}
                </p>
              )}

              <p className="text-sm sm:text-[15px] text-zinc-300/95 leading-relaxed line-clamp-2 sm:line-clamp-3 max-w-xl">
                {current.synopsis}
              </p>

              {/* Single dominant primary CTA + quiet secondary controls */}
              <div className="flex flex-wrap items-center gap-2.5 pt-1.5">
                {current.isPlayable ? (
                  <button
                    type="button"
                    onClick={() => onPlay(current)}
                    className="inline-flex items-center gap-2.5 px-6 py-3 rounded-xl bg-[#006FEE] hover:bg-[#005BC4] text-white font-display text-sm font-semibold shadow-lg shadow-[#006FEE]/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#60A5FA]"
                  >
                    <Play className="w-4 h-4 fill-current" />
                    {hasProgress ? 'Continuar assistindo' : 'Assistir agora'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => onOpenDetails(current)}
                    className="inline-flex items-center gap-2.5 px-6 py-3 rounded-xl bg-[#006FEE] hover:bg-[#005BC4] text-white font-display text-sm font-semibold shadow-lg shadow-[#006FEE]/25 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                  >
                    <Info className="w-4 h-4" />
                    Ver ficha e fontes
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void toggleWatchlist(current)}
                  className={`inline-flex items-center gap-2 px-4 py-3 rounded-xl border backdrop-blur-md text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    inWatchlist
                      ? 'bg-[#006FEE]/20 border-[#60A5FA] text-white'
                      : 'bg-white/10 border-white/20 text-white hover:bg-white/20'
                  }`}
                >
                  {inWatchlist ? <Check className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
                  {inWatchlist ? 'Salvo' : 'Minha Lista'}
                </button>

                <button
                  type="button"
                  onClick={() => onOpenDetails(current)}
                  className="inline-flex items-center gap-2 px-4 py-3 rounded-xl bg-white/10 border border-white/20 backdrop-blur-md text-zinc-100 hover:bg-white/20 text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Info className="w-4 h-4" />
                  Detalhes
                </button>
              </div>
            </div>

            {/* Cinextma-style interactive slide navigation */}
            {items.length > 1 && (
              <div className="flex items-center justify-between lg:flex-col lg:items-end gap-3 shrink-0">
                <div className="flex items-center gap-1.5">
                  {items.map((it, i) => (
                    <button
                      key={it.id}
                      type="button"
                      aria-label={`Ir para destaque ${i + 1}: ${it.title}`}
                      onClick={() => setIndex(i)}
                      className={`h-1.5 rounded-full transition-all cursor-pointer ${
                        i === index ? 'w-7 bg-[#006FEE]' : 'w-2 bg-white/35 hover:bg-white/60'
                      }`}
                    />
                  ))}
                </div>
                <div className="hidden sm:flex items-center gap-2">
                  <button
                    type="button"
                    aria-label="Destaque anterior"
                    onClick={() => setIndex((prev) => (prev - 1 + items.length) % items.length)}
                    className="w-9 h-9 rounded-xl bg-black/45 border border-white/15 backdrop-blur-md text-zinc-200 hover:text-white hover:border-[#60A5FA] inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    aria-label="Próximo destaque"
                    onClick={() => setIndex((prev) => (prev + 1) % items.length)}
                    className="w-9 h-9 rounded-xl bg-black/45 border border-white/15 backdrop-blur-md text-zinc-200 hover:text-white hover:border-[#60A5FA] inline-flex items-center justify-center transition-colors cursor-pointer"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>
    </div>
  );
};
