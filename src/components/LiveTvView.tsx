import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  ExternalLink,
  Globe,
  Loader2,
  Maximize,
  Pause,
  Play,
  Radio,
  RefreshCw,
  Search,
  ShieldAlert,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { LiveChannelItem, LiveTvCatalogResponse } from '../shared/types.ts';
import { luminaApi } from '../lib/api.ts';

export const LiveTvView: React.FC = () => {
  const [country, setCountry] = useState<string>('BR');
  const [category, setCategory] = useState<string>('all');
  const [language, setLanguage] = useState<string>('all');
  const [query, setQuery] = useState<string>('');
  const [debouncedQuery, setDebouncedQuery] = useState<string>('');

  const [data, setData] = useState<LiveTvCatalogResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const [activeChannel, setActiveChannel] = useState<LiveChannelItem | null>(null);
  const [useProxy, setUseProxy] = useState<boolean>(false);
  const [playerState, setPlayerState] = useState<'idle' | 'loading' | 'playing' | 'paused' | 'error'>('idle');
  const [playerError, setPlayerError] = useState<string | null>(null);
  const [muted, setMuted] = useState<boolean>(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const loadChannels = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await luminaApi.getLiveChannels({
        country,
        category,
        language,
        q: debouncedQuery || undefined,
        limit: 120,
      });
      setData(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar os canais de TV ao vivo.');
    } finally {
      setLoading(false);
    }
  }, [country, category, language, debouncedQuery]);

  useEffect(() => {
    void loadChannels();
  }, [loadChannels]);

  const selectChannel = (channel: LiveChannelItem) => {
    setActiveChannel(channel);
    setUseProxy(Boolean(channel.referrer || channel.userAgent));
    setPlayerError(null);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  // Attach HLS stream to player whenever activeChannel or useProxy changes
  useEffect(() => {
    const video = videoRef.current;
    if (!activeChannel || !video) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    const targetUrl = useProxy ? activeChannel.proxiedStreamUrl : activeChannel.streamUrl;
    setPlayerState('loading');
    setPlayerError(null);

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: true,
        backBufferLength: 30,
      });
      hlsRef.current = hls;
      hls.loadSource(targetUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        void video.play().then(
          () => setPlayerState('playing'),
          () => setPlayerState('paused'),
        );
      });

      hls.on(Hls.Events.ERROR, (_evt, errData) => {
        if (errData.fatal) {
          if (!useProxy && activeChannel.proxiedStreamUrl) {
            setUseProxy(true);
            return;
          }
          setPlayerState('error');
          setPlayerError(
            activeChannel.isGeoBlocked
              ? 'Este canal possui restrição geográfica (Geo-blocked) ou está fora do ar no momento.'
              : activeChannel.isNot247
                ? 'Este canal não transmite 24/7 e pode estar fora do ar neste horário.'
                : 'Não foi possível reproduzir este stream HLS no navegador. Tente outro canal ou ative o proxy.',
          );
          hls.destroy();
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = targetUrl;
      video.addEventListener(
        'loadedmetadata',
        () => {
          void video.play().then(
            () => setPlayerState('playing'),
            () => setPlayerState('paused'),
          );
        },
        { once: true },
      );
      video.onerror = () => {
        setPlayerState('error');
        setPlayerError('Stream indisponível ou bloqueado pelo servidor de origem.');
      };
    } else {
      setPlayerState('error');
      setPlayerError('Seu navegador não suporta reprodução HLS.');
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [activeChannel, useProxy]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play().then(() => setPlayerState('playing')).catch(() => undefined);
    } else {
      video.pause();
      setPlayerState('paused');
    }
  };

  const toggleMute = () => {
    const video = videoRef.current;
    if (!video) return;
    video.muted = !video.muted;
    setMuted(video.muted);
  };

  const toggleFullscreen = () => {
    const el = playerContainerRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      void document.exitFullscreen();
    } else {
      void el.requestFullscreen?.();
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="inline-flex items-center gap-2 text-xs font-semibold text-[#25D995] mb-1">
            <Radio className="w-3.5 h-3.5 animate-pulse" />
            <span>iptv-org · Transmissões Públicas HLS</span>
          </div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
            TV ao Vivo
          </h1>
          <p className="text-sm text-[#A8ADBD] mt-1">
            Canais públicos e abertos via HLS com filtro por país, categoria e idioma. Canais da blocklist são ocultados automaticamente.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void loadChannels()}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-white self-start sm:self-auto cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Atualizar grade
        </button>
      </div>

      {/* Live HLS Player Stage */}
      {activeChannel && (
        <section className="rounded-2xl bg-[#0D1017] border border-[#282E3A] overflow-hidden shadow-2xl">
          <div ref={playerContainerRef} className="relative aspect-video max-h-[540px] w-full bg-black">
            <video
              ref={videoRef}
              playsInline
              muted={muted}
              className="w-full h-full object-contain bg-black"
            />

            {playerState === 'loading' && (
              <div className="absolute inset-0 bg-black/60 flex flex-col items-center justify-center gap-3">
                <Loader2 className="w-9 h-9 animate-spin text-[#7755FF]" />
                <p className="text-xs text-[#A8ADBD]">Conectando ao sinal ao vivo de {activeChannel.name}...</p>
              </div>
            )}

            {playerState === 'error' && playerError && (
              <div className="absolute inset-0 bg-[#07080C]/90 flex items-center justify-center p-6">
                <div className="max-w-md text-center space-y-3">
                  <ShieldAlert className="w-9 h-9 text-[#F5B942] mx-auto" />
                  <h3 className="font-display text-base font-bold text-white">Sinal indisponível</h3>
                  <p className="text-xs text-[#A8ADBD] leading-relaxed">{playerError}</p>
                  <div className="flex items-center justify-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setUseProxy((p) => !p)}
                      className="px-3.5 py-2 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-xs font-semibold text-white cursor-pointer"
                    >
                      {useProxy ? 'Tentar conexão direta' : 'Tentar via proxy HLS'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveChannel(null)}
                      className="px-3.5 py-2 rounded-lg bg-[#141821] border border-[#282E3A] text-xs text-[#A8ADBD] hover:text-white cursor-pointer"
                    >
                      Fechar player
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* Minimal Bottom Control Overlay */}
            <div className="absolute inset-x-0 bottom-0 p-4 bg-gradient-to-t from-black/90 via-black/40 to-transparent flex items-center justify-between gap-4">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="w-9 h-9 rounded-lg bg-[#141821]/90 border border-[#282E3A] hover:border-[#7755FF] text-white inline-flex items-center justify-center cursor-pointer"
                  aria-label={playerState === 'playing' ? 'Pausar' : 'Reproduzir'}
                >
                  {playerState === 'playing' ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4" />}
                </button>
                <button
                  type="button"
                  onClick={toggleMute}
                  className="w-9 h-9 rounded-lg bg-[#141821]/90 border border-[#282E3A] hover:border-[#7755FF] text-white inline-flex items-center justify-center cursor-pointer"
                  aria-label={muted ? 'Ativar som' : 'Silenciar'}
                >
                  {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                </button>
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#F05252]/20 border border-[#F05252]/40 text-[11px] font-semibold text-[#F05252]">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#F05252] animate-pulse" />
                  AO VIVO
                </span>
                {activeChannel.quality && (
                  <span className="text-xs font-mono text-[#A8ADBD]">{activeChannel.quality}</span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setUseProxy((p) => !p)}
                  className={`px-3 py-1.5 rounded-lg border text-[11px] font-medium cursor-pointer ${
                    useProxy
                      ? 'bg-[#7755FF]/20 border-[#7755FF] text-[#A58AFF]'
                      : 'bg-[#141821]/90 border-[#282E3A] text-[#A8ADBD] hover:text-white'
                  }`}
                >
                  {useProxy ? 'Proxy HLS ativo' : 'Stream direto'}
                </button>
                <button
                  type="button"
                  onClick={toggleFullscreen}
                  className="w-9 h-9 rounded-lg bg-[#141821]/90 border border-[#282E3A] hover:border-[#7755FF] text-white inline-flex items-center justify-center cursor-pointer"
                  aria-label="Tela cheia"
                >
                  <Maximize className="w-4 h-4" />
                </button>
              </div>
            </div>
          </div>

          {/* Active Channel Details & Required Geo-blocked / Not 24/7 Warnings */}
          <div className="p-4 sm:p-5 flex flex-col md:flex-row md:items-center justify-between gap-4 border-t border-[#282E3A]">
            <div className="flex items-center gap-3.5 min-w-0">
              {activeChannel.logo ? (
                <img
                  src={activeChannel.logo}
                  alt={activeChannel.name}
                  className="w-12 h-12 rounded-xl object-contain bg-[#141821] border border-[#282E3A] p-1.5 shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-xl bg-[#141821] border border-[#282E3A] flex items-center justify-center shrink-0">
                  <Tv className="w-5 h-5 text-[#A58AFF]" />
                </div>
              )}
              <div className="min-w-0">
                <h2 className="font-display text-lg font-bold text-white truncate">{activeChannel.name}</h2>
                <p className="text-xs text-[#A8ADBD] truncate">
                  {activeChannel.countryName || activeChannel.country} ({activeChannel.country})
                  {activeChannel.categories.length > 0 ? ` · ${activeChannel.categories.join(', ')}` : ''}
                  {activeChannel.referrer || activeChannel.userAgent
                    ? ' · Headers referrer/user-agent encaminhados via proxy'
                    : ''}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeChannel.isGeoBlocked && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F5B942]/15 border border-[#F5B942]/40 text-xs font-medium text-[#F5B942]">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Aviso: Geo-blocked
                </span>
              )}
              {activeChannel.isNot247 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F5B942]/15 border border-[#F5B942]/40 text-xs font-medium text-[#F5B942]">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  Aviso: Not 24/7
                </span>
              )}
              {activeChannel.epgGuideUrl && (
                <a
                  href={activeChannel.epgGuideUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs text-[#A58AFF]"
                >
                  Guia EPG
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
              {activeChannel.website && (
                <a
                  href={activeChannel.website}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs text-[#A8ADBD] hover:text-white"
                >
                  Site oficial
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              )}
            </div>
          </div>
        </section>
      )}

      {/* Filter Bar */}
      <div className="p-4 rounded-2xl bg-[#0D1017] border border-[#282E3A] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="relative">
          <Search className="w-4 h-4 text-[#777F91] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar canal (ex.: TV Cultura, News)..."
            className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-[#141821] border border-[#282E3A] focus:border-[#7755FF] outline-none text-xs text-white placeholder:text-[#777F91]"
          />
        </div>

        <label className="flex items-center gap-2 px-3 py-2 rounded-xl bg-[#141821] border border-[#282E3A] text-xs text-[#A8ADBD]">
          <Globe className="w-4 h-4 text-[#A58AFF] shrink-0" />
          <select
            aria-label="Filtrar por país"
            value={country}
            onChange={(e) => setCountry(e.target.value)}
            className="bg-transparent text-white outline-none w-full cursor-pointer"
          >
            <option value="BR" className="bg-[#141821]">Brasil (BR)</option>
            <option value="ALL" className="bg-[#141821]">Todos os países</option>
            {(data?.countries || [])
              .filter((c) => c.code !== 'BR')
              .map((c) => (
                <option key={c.code} value={c.code} className="bg-[#141821]">
                  {c.name} ({c.code}) · {c.count}
                </option>
              ))}
          </select>
        </label>

        <select
          aria-label="Filtrar por categoria"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="px-3 py-2.5 rounded-xl bg-[#141821] border border-[#282E3A] text-xs text-white outline-none cursor-pointer"
        >
          <option value="all" className="bg-[#141821]">Todas as categorias</option>
          {(data?.categories || []).map((cat) => (
            <option key={cat.id} value={cat.id} className="bg-[#141821]">
              {cat.name}
            </option>
          ))}
        </select>

        <select
          aria-label="Filtrar por idioma"
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
          className="px-3 py-2.5 rounded-xl bg-[#141821] border border-[#282E3A] text-xs text-white outline-none cursor-pointer"
        >
          <option value="all" className="bg-[#141821]">Todos os idiomas</option>
          {(data?.languages || []).map((lang) => (
            <option key={lang} value={lang} className="bg-[#141821]">
              {lang.toUpperCase()}
            </option>
          ))}
        </select>
      </div>

      {/* Status Bar */}
      {data && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#777F91] tabular-nums">
          <span>
            Exibindo <strong className="text-white">{data.channels.length}</strong> de{' '}
            <strong className="text-white">{data.total}</strong> canais disponíveis
            {country !== 'ALL' ? ` em ${country}` : ''}.
          </span>
          <span>Canais da blocklist.json e NSFW ocultados automaticamente</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-[#F05252]/10 border border-[#F05252]/40 text-sm text-[#F05252]">
          {error}
        </div>
      )}

      {/* Channel Grid */}
      {loading ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {Array.from({ length: 12 }).map((_, idx) => (
            <div key={idx} className="h-32 rounded-2xl bg-[#141821] border border-[#282E3A] animate-pulse" />
          ))}
        </div>
      ) : !data || data.channels.length === 0 ? (
        <div className="py-16 text-center rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-2">
          <p className="font-display text-base font-semibold text-white">
            Nenhum canal encontrado com esses filtros
          </p>
          <p className="text-xs text-[#777F91]">
            Experimente limpar a busca ou mudar o país para &quot;Todos os países&quot;.
          </p>
          <button
            type="button"
            onClick={() => {
              setCountry('BR');
              setCategory('all');
              setLanguage('all');
              setQuery('');
            }}
            className="mt-2 px-4 py-2 rounded-lg bg-[#7755FF] text-xs font-semibold text-white cursor-pointer"
          >
            Restaurar filtros (Brasil)
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
          {data.channels.map((ch) => {
            const isSelected = activeChannel?.id === ch.id;
            return (
              <button
                key={`${ch.id}-${ch.streamUrl}`}
                type="button"
                onClick={() => selectChannel(ch)}
                className={`text-left p-4 rounded-2xl border transition-all cursor-pointer flex flex-col justify-between gap-3 ${
                  isSelected
                    ? 'bg-[#141821] border-[#7755FF] shadow-lg shadow-[#7755FF]/15'
                    : 'bg-[#0D1017] border-[#282E3A] hover:border-[#7755FF]/70 hover:bg-[#141821]/70'
                }`}
              >
                <div className="flex items-start gap-3">
                  {ch.logo ? (
                    <img
                      src={ch.logo}
                      alt={ch.name}
                      loading="lazy"
                      className="w-11 h-11 rounded-xl object-contain bg-[#141821] border border-[#282E3A] p-1 shrink-0"
                    />
                  ) : (
                    <div className="w-11 h-11 rounded-xl bg-[#141821] border border-[#282E3A] flex items-center justify-center shrink-0 font-display text-xs font-bold text-[#A58AFF]">
                      {ch.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-sm font-bold text-white truncate">{ch.name}</p>
                    <p className="text-[11px] text-[#A8ADBD] truncate mt-0.5">
                      {ch.countryName || ch.country} · {ch.categories.slice(0, 2).join(', ') || 'Geral'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#282E3A]/70">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    {ch.quality && (
                      <span className="px-1.5 py-0.5 rounded bg-[#141821] border border-[#282E3A] text-[#A8ADBD] font-mono">
                        {ch.quality}
                      </span>
                    )}
                    {ch.isGeoBlocked && (
                      <span className="px-1.5 py-0.5 rounded bg-[#F5B942]/15 border border-[#F5B942]/40 text-[#F5B942] font-medium">
                        Geo-blocked
                      </span>
                    )}
                    {ch.isNot247 && (
                      <span className="px-1.5 py-0.5 rounded bg-[#F5B942]/15 border border-[#F5B942]/40 text-[#F5B942] font-medium">
                        Not 24/7
                      </span>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#A58AFF]">
                    <Play className="w-3 h-3 fill-current" />
                    {isSelected ? 'Reproduzindo' : 'Assistir'}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
