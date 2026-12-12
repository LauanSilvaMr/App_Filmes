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
      <section className="relative w-full h-[54vh] min-h-[420px] lg:h-[65vh] lg:max-h-[680px] bg-[#0D1017] overflow-hidden">
        <img
          src={FALLBACK_HERO_IMG}
          alt="LUMINA PLAY Cinema"
          className="w-full h-full object-cover opacity-45"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#07080C] via-[#07080C]/55 to-transparent" />
        <div className="absolute inset-0 max-w-[1440px] mx-auto px-5 sm:px-10 flex flex-col justify-end pb-14 space-y-4">
          <div className="h-4 w-48 rounded bg-[#1B202B] animate-pulse" />
          <div className="h-12 w-2/3 max-w-xl rounded bg-[#1B202B] animate-pulse" />
          <div className="h-4 w-full max-w-lg rounded bg-[#1B202B] animate-pulse" />
          <div className="flex gap-3 pt-2">
            <div className="h-11 w-36 rounded-lg bg-[#1B202B] animate-pulse" />
            <div className="h-11 w-36 rounded-lg bg-[#1B202B] animate-pulse" />
          </div>
        </div>
      </section>
    );
  }

  const current = items[index];
  if (!current) {
    return (
      <section className="relative w-full h-[52vh] min-h-[380px] bg-[#0D1017] overflow-hidden">
        <img
          src={FALLBACK_HERO_IMG}
          alt="LUMINA PLAY"
          className="w-full h-full object-cover opacity-60"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-[#07080C] via-[#07080C]/55 to-transparent" />
        <div className="absolute inset-0 max-w-[1440px] mx-auto px-5 sm:px-10 flex flex-col justify-end pb-14">
          <p className="text-xs font-medium text-[#A58AFF] tracking-wide">Streaming Audiovisual Aberto</p>
          <h1 className="font-display text-3xl sm:text-5xl font-bold text-white mt-2 max-w-2xl" style={{ textWrap: 'balance' }}>
            Cinema aberto, catálogos globais e suas bibliotecas em um só lugar.
          </h1>
        </div>
      </section>
    );
  }

  const entry = getEntryForMedia(current.id);
  const inWatchlist = entry?.inWatchlist ?? false;
  const hasProgress = (entry?.progressSeconds ?? 0) > 20;

  return (
    <section className="relative w-full h-[58vh] min-h-[460px] lg:h-[66vh] lg:max-h-[680px] overflow-hidden bg-[#07080C]">
      {/* Panoramic cinema base + media backdrop */}
      <img
        src={FALLBACK_HERO_IMG}
        alt=""
        aria-hidden="true"
        className="absolute inset-0 w-full h-full object-cover opacity-35 scale-105"
      />
      {(current.backdropUrl || current.posterUrl) && (
        <MediaImage
          src={current.backdropUrl || current.posterUrl}
          alt={current.title}
          priority
          className="absolute inset-0 w-full h-full object-cover opacity-65 transition-opacity duration-500"
        />
      )}

      {/* Measured contrast scrims */}
      <div className="absolute inset-0 bg-gradient-to-r from-[#07080C] via-[#07080C]/80 to-[#07080C]/20" />
      <div className="absolute inset-0 bg-gradient-to-t from-[#07080C] via-[#07080C]/35 to-[#07080C]/45" />

      <div className="relative z-10 h-full max-w-[1440px] mx-auto px-5 sm:px-10 flex flex-col justify-end pb-12 sm:pb-16">
        <div className="max-w-2xl space-y-4">
          {/* Clean unboxed metadata kicker */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-[13px] font-medium text-[#A8ADBD] tabular-nums">
            <span className="text-[#A58AFF] font-semibold">{current.providerName}</span>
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
                <span className="text-white">{current.qualityLabel}</span>
              </>
            )}
            {typeof current.rating === 'number' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#F5B942]">★ {current.rating.toFixed(1)}</span>
              </>
            )}
            {current.isPlayable && current.isFree && !current.hasAds && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-[#25D995]">Gratuito e sem anúncios</span>
              </>
            )}
          </div>

          <h1
            className="font-display text-3xl sm:text-5xl font-extrabold tracking-tight text-white leading-[1.08]"
            style={{ textWrap: 'balance' }}
          >
            {current.title}
          </h1>

          {current.genres.length > 0 && (
            <p className="text-xs sm:text-sm text-[#A8ADBD]">
              {current.genres.slice(0, 4).join(' · ')}
            </p>
          )}

          <p className="text-sm sm:text-[15px] text-[#A8ADBD] leading-relaxed line-clamp-3 max-w-xl">
            {current.synopsis}
          </p>

          {/* Primary Actions — strictly only show Play when playable */}
          <div className="flex flex-wrap items-center gap-3 pt-2">
            {current.isPlayable ? (
              <button
                type="button"
                onClick={() => onPlay(current)}
                className="inline-flex items-center gap-2.5 px-6 py-3 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white font-display text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#A58AFF]"
              >
                <Play className="w-4 h-4 fill-current" />
                {hasProgress ? 'Continuar assistindo' : 'Assistir agora'}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => onOpenDetails(current)}
                className="inline-flex items-center gap-2.5 px-6 py-3 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white font-display text-sm font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Info className="w-4 h-4" />
                Ver ficha e fontes
              </button>
            )}

            <button
              type="button"
              onClick={() => void toggleWatchlist(current)}
              className={`inline-flex items-center gap-2 px-5 py-3 rounded-lg border text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                inWatchlist
                  ? 'bg-[#7755FF]/15 border-[#7755FF] text-[#A58AFF]'
                  : 'bg-[#141821]/85 border-[#282E3A] text-white hover:border-[#A58AFF]'
              }`}
            >
              {inWatchlist ? <Check className="w-4 h-4" /> : <Bookmark className="w-4 h-4" />}
              {inWatchlist ? 'Na Minha Lista' : 'Minha Lista'}
            </button>

            <button
              type="button"
              onClick={() => onOpenDetails(current)}
              className="inline-flex items-center gap-2 px-5 py-3 rounded-lg bg-[#141821]/85 border border-[#282E3A] text-[#A8ADBD] hover:text-white hover:border-[#A58AFF] text-sm font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Info className="w-4 h-4" />
              Mais informações
            </button>
          </div>
        </div>

        {/* Slide navigation & indicators */}
        {items.length > 1 && (
          <div className="mt-8 flex items-center justify-between">
            <div className="flex items-center gap-2">
              {items.map((it, i) => (
                <button
                  key={it.id}
                  type="button"
                  aria-label={`Ir para destaque ${i + 1}: ${it.title}`}
                  onClick={() => setIndex(i)}
                  className={`h-1.5 rounded-full transition-all cursor-pointer ${
                    i === index ? 'w-8 bg-[#7755FF]' : 'w-2.5 bg-[#282E3A] hover:bg-[#777F91]'
                  }`}
                />
              ))}
            </div>
            <div className="hidden sm:flex items-center gap-2">
              <button
                type="button"
                aria-label="Destaque anterior"
                onClick={() => setIndex((prev) => (prev - 1 + items.length) % items.length)}
                className="w-9 h-9 rounded-lg bg-[#141821]/80 border border-[#282E3A] text-[#A8ADBD] hover:text-white hover:border-[#7755FF] inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                aria-label="Próximo destaque"
                onClick={() => setIndex((prev) => (prev + 1) % items.length)}
                className="w-9 h-9 rounded-lg bg-[#141821]/80 border border-[#282E3A] text-[#A8ADBD] hover:text-white hover:border-[#7755FF] inline-flex items-center justify-center transition-colors cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
};
