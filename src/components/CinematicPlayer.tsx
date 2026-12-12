import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import * as dashjs from 'dashjs';
import {
  Activity,
  ArrowLeft,
  Captions,
  Copy,
  Crown,
  Download,
  Gauge,
  Layers,
  Loader2,
  Lock,
  Maximize,
  Minimize,
  Moon,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  Send,
  Settings,
  SkipForward,
  Sparkles,
  Unlock,
  Upload,
  Users,
  Volume2,
  VolumeX,
  AlertCircle,
} from 'lucide-react';
import type {
  AudioDspSettings,
  DeviceProfile,
  EnhancementSettings,
  EpisodeItem,
  MediaDetails,
  PlaybackTelemetry,
  ResolvedSource,
  StreamVariant,
  WatchPartyState,
} from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { luminaApi } from '../lib/api.ts';
import { prefetcher } from '../lib/prefetcher.ts';
import { analyzeDeviceProfile, getPresetForMode } from '../engine/deviceAnalyzer.ts';
import { buildCssHardwareFilter, WebGLEnhancer } from '../engine/webglEnhancer.ts';
import { getAudioPreset, LuminaAudioEngine } from '../engine/audioEngine.ts';
import { getFrameBudgetMs, PerformanceController, readNetworkMetrics } from '../engine/performanceController.ts';
import { exportCuesToFile, findActiveCueText, parseVttOrSrt, type ParsedCue } from '../engine/subtitleTools.ts';
import { LuminaAiPanel } from './LuminaAiPanel.tsx';

interface CinematicPlayerProps {
  details: MediaDetails;
  initialSource: ResolvedSource;
  activeEpisode?: EpisodeItem;
  initialWatchPartyCode?: string;
  onSelectEpisode?: (episode: EpisodeItem, source: ResolvedSource) => void;
  onClose: () => void;
}

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function formatTime(secs: number): string {
  if (!Number.isFinite(secs) || secs < 0) return '00:00';
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const CinematicPlayer: React.FC<CinematicPlayerProps> = ({
  details,
  initialSource,
  activeEpisode,
  initialWatchPartyCode,
  onSelectEpisode,
  onClose,
}) => {
  const { activeProfile, updateActiveProfilePrefs, getEntryForMedia, savePlaybackProgress } = useLumina();

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<dashjs.MediaPlayerClass | null>(null);
  const webglRef = useRef<WebGLEnhancer | null>(null);
  const audioEngineRef = useRef<LuminaAudioEngine | null>(null);
  const perfCtrlRef = useRef<PerformanceController>(new PerformanceController());
  const hideTimerRef = useRef<number | null>(null);
  const isRemoteSyncRef = useRef(false);
  const prefetchedNextEpRef = useRef<string | null>(null);

  const [source, setSource] = useState<ResolvedSource>(initialSource);
  const [variantIdx, setVariantIdx] = useState<number>(0);
  const [hlsLevels, setHlsLevels] = useState<{ index: number; height: number }[]>([]);
  const [selectedHlsLevel, setSelectedHlsLevel] = useState<number>(-1); // -1 = Auto

  // Sync when episode changes from parent
  useEffect(() => {
    setSource(initialSource);
    setVariantIdx(0);
    prefetchedNextEpRef.current = null;
    webglRef.current?.resetCorsFlag();
    perfCtrlRef.current.reset();
  }, [initialSource, activeEpisode?.id]);

  const [isPlaying, setIsPlaying] = useState(false);
  const [isBuffering, setIsBuffering] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [locked, setLocked] = useState(false);

  const [activePanel, setActivePanel] = useState<'none' | 'settings' | 'subtitles' | 'sources' | 'ai' | 'stats' | 'party'>(
    initialWatchPartyCode ? 'party' : 'none',
  );
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  // LUMINA AI ENGINE state
  const [deviceProfile, setDeviceProfile] = useState<DeviceProfile | null>(null);
  const [enhancement, setEnhancement] = useState<EnhancementSettings>(() => getPresetForMode('original'));
  const [audioDsp, setAudioDsp] = useState<AudioDspSettings>(() => getAudioPreset('original'));
  const [audioCorsRestricted, setAudioCorsRestricted] = useState(false);
  const [telemetry, setTelemetry] = useState<PlaybackTelemetry>({
    nativeWidth: 0,
    nativeHeight: 0,
    outputWidth: 0,
    outputHeight: 0,
    nativeFps: 30,
    renderFps: 30,
    droppedFrames: 0,
    totalFrames: 0,
    frameProcessMs: 0,
    frameBudgetMs: 33.33,
    bufferAheadSec: 0,
    estimatedBandwidthMbps: null,
    estimatedDataMbPerHour: null,
    pipeline: 'native_video',
    corsRestricted: false,
    autoThrottledReason: null,
  });

  // Subtitles & Bilingual Dual-Caption state
  const [activeSubId, setActiveSubId] = useState<string>('off');
  const [secondarySubId, setSecondarySubId] = useState<string>('off');
  const [customSubTrack, setCustomSubTrack] = useState<{ id: string; label: string; url: string; cues: ParsedCue[] } | null>(null);
  const [primaryCues, setPrimaryCues] = useState<ParsedCue[]>([]);
  const [secondaryCues, setSecondaryCues] = useState<ParsedCue[]>([]);
  const [subOffsetSec, setSubOffsetSec] = useState<number>(0);

  // Sleep timer
  const [sleepMinutes, setSleepMinutes] = useState<number>(0);
  const sleepTimeoutRef = useRef<number | null>(null);

  // Watch Party WebSocket state
  const wsRef = useRef<WebSocket | null>(null);
  const [partyCode, setPartyCode] = useState<string>(initialWatchPartyCode || '');
  const [joinCodeInput, setJoinCodeInput] = useState<string>('');
  const [partyState, setPartyState] = useState<WatchPartyState | null>(null);
  const [myMemberId, setMyMemberId] = useState<string>('');
  const [partyStatus, setPartyStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [chatText, setChatText] = useState('');
  const [copiedRoom, setCopiedRoom] = useState(false);

  const currentVariant: StreamVariant | undefined = source.variants[variantIdx] || source.variants[0];

  const officialEmbedUrl = useMemo(() => {
    if (source.playbackType !== 'embed' || !currentVariant?.url) return null;
    try {
      const parsed = new URL(currentVariant.url);
      if (parsed.protocol !== 'https:') return null;
      const host = parsed.hostname.toLowerCase();
      const allowedHost =
        (host === 'www.youtube.com' || host === 'youtube.com' || host === 'www.youtube-nocookie.com') &&
        parsed.pathname.startsWith('/embed/')
          ? true
          : (host === 'www.dailymotion.com' || host === 'dailymotion.com' || host === 'geo.dailymotion.com') &&
              (parsed.pathname.startsWith('/embed/') || parsed.pathname === '/player.html')
            ? true
            : false;
      return allowedHost ? parsed.toString() : null;
    } catch {
      return null;
    }
  }, [source.playbackType, currentVariant?.url]);

  // Next playable episode resolution
  const nextEpisode = useMemo(() => {
    if (!activeEpisode || !details.seasons) return null;
    const allPlayable: EpisodeItem[] = [];
    for (const s of details.seasons) {
      for (const ep of s.episodes) {
        if (ep.isPlayable && ep.sources && ep.sources.length > 0) allPlayable.push(ep);
      }
    }
    const idx = allPlayable.findIndex((e) => e.id === activeEpisode.id);
    if (idx >= 0 && idx + 1 < allPlayable.length) return allPlayable[idx + 1];
    return null;
  }, [activeEpisode, details.seasons]);

  const savedEntry = getEntryForMedia(details.id);
  const initialSavedSeconds =
    savedEntry &&
    !activeEpisode &&
    savedEntry.progressSeconds > 15 &&
    savedEntry.progressSeconds < (savedEntry.durationSeconds || 99999) - 25
      ? savedEntry.progressSeconds
      : 0;
  const [resumePromptSec, setResumePromptSec] = useState<number>(initialSavedSeconds);
  const resumeAtRef = useRef<number>(0);

  // Analyze device once when player mounts
  useEffect(() => {
    void analyzeDeviceProfile().then((prof) => setDeviceProfile(prof));
  }, []);

  // Detect real browser codec capabilities
  const codecSupport = useMemo(() => {
    const v = document.createElement('video');
    return {
      h264: Boolean(v.canPlayType('video/mp4; codecs="avc1.42E01E"')),
      hevc: Boolean(v.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"')),
      vp9: Boolean(v.canPlayType('video/webm; codecs="vp9"')),
      av1: Boolean(v.canPlayType('video/mp4; codecs="av01.0.04M.08"')),
      hls: Hls.isSupported() || Boolean(v.canPlayType('application/vnd.apple.mpegurl')),
      dash: typeof MediaSource !== 'undefined',
    };
  }, []);

  const showTempNotice = useCallback((msg: string) => {
    setNoticeMsg(msg);
    window.setTimeout(() => setNoticeMsg((prev) => (prev === msg ? null : prev)), 4000);
  }, []);

  // Attach media stream (MPEG-DASH via dashjs, HLS via hls.js/native, or direct HTML5 MP4/WebM/OGV)
  useEffect(() => {
    if (officialEmbedUrl) {
      setErrorMsg(null);
      setIsBuffering(false);
      return;
    }
    const video = videoRef.current;
    if (!video || !currentVariant) return;

    setErrorMsg(null);
    setIsBuffering(true);
    setHlsLevels([]);
    setSelectedHlsLevel(-1);

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (dashRef.current) {
      dashRef.current.reset();
      dashRef.current = null;
    }

    const seekOnLoaded = () => {
      if (resumeAtRef.current > 0 && Number.isFinite(video.duration) && resumeAtRef.current < video.duration - 10) {
        video.currentTime = resumeAtRef.current;
        resumeAtRef.current = 0;
      }
    };

    if (currentVariant.format === 'dash') {
      try {
        const player = dashjs.MediaPlayer().create();
        player.initialize(video, currentVariant.url, true);
        dashRef.current = player;
        video.addEventListener('loadedmetadata', seekOnLoaded, { once: true });
      } catch {
        handleSourceFailover();
      }
    } else if (currentVariant.format === 'hls') {
      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
          maxBufferLength: 30,
        });
        hlsRef.current = hls;
        hls.loadSource(currentVariant.url);
        hls.attachMedia(video);
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          setHlsLevels(
            hls.levels.map((l, idx) => ({ index: idx, height: l.height || 720 })),
          );
          seekOnLoaded();
          void video.play().catch(() => {});
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (data.fatal) {
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              hls.startLoad();
            } else if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
              hls.recoverMediaError();
            } else {
              handleSourceFailover();
            }
          }
        });
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = currentVariant.url;
        video.addEventListener('loadedmetadata', seekOnLoaded, { once: true });
        void video.play().catch(() => {});
      } else {
        setErrorMsg('Este navegador não suporta reprodução HLS.');
      }
    } else {
      video.src = currentVariant.url;
      video.addEventListener('loadedmetadata', seekOnLoaded, { once: true });
      void video.play().catch(() => {});
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (dashRef.current) {
        dashRef.current.reset();
        dashRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id, currentVariant?.url]);

  // Attach Web Audio DSP safely when settings deviate from original
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !currentVariant) return;
    if (audioDsp.preset === 'original' && !audioDsp.normalize && !audioDsp.dynamicRangeCompression && audioDsp.dialogueBoost === 0 && audioDsp.bass === 0 && audioDsp.mid === 0 && audioDsp.treble === 0 && audioDsp.balance === 0) {
      if (audioEngineRef.current?.active) {
        audioEngineRef.current.applySettings(audioDsp);
      }
      return;
    }
    if (!audioEngineRef.current) {
      audioEngineRef.current = new LuminaAudioEngine();
    }
    const ok = audioEngineRef.current.attach(video, currentVariant.url);
    setAudioCorsRestricted(audioEngineRef.current.corsRestricted);
    if (ok) {
      audioEngineRef.current.applySettings(audioDsp);
    }
  }, [audioDsp, currentVariant]);

  useEffect(() => {
    return () => {
      audioEngineRef.current?.destroy();
      webglRef.current?.destroy();
    };
  }, []);

  // Real-time LUMINA AI ENGINE WebGL2/CSS Pipeline + Telemetry Loop
  const enhancementActive = enhancement.mode !== 'original';
  useEffect(() => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video) return;

    let rafId = 0;
    let frameCount = 0;
    let lastFpsSample = performance.now();
    let measuredFps = 30;
    let lastTelemetryPush = 0;

    if (enhancementActive && canvas && !webglRef.current) {
      webglRef.current = new WebGLEnhancer(canvas);
    }

    const tick = (now: number) => {
      frameCount++;
      let processMs = 0;
      let outW = video.videoWidth || 0;
      let outH = video.videoHeight || 0;
      let pipeline: PlaybackTelemetry['pipeline'] = 'native_video';
      let corsRestricted = false;

      if (enhancementActive) {
        if (webglRef.current && webglRef.current.isWebGLReady && !webglRef.current.corsRestricted) {
          const res = webglRef.current.renderFrame(video, enhancement);
          if (res.ok) {
            processMs = res.processMs;
            outW = res.outputWidth;
            outH = res.outputHeight;
            pipeline = 'webgl2_shader';
          } else {
            corsRestricted = webglRef.current.corsRestricted;
            pipeline = 'css_hardware_fallback';
          }
        } else {
          corsRestricted = Boolean(webglRef.current?.corsRestricted);
          pipeline = 'css_hardware_fallback';
        }
      }

      if (now - lastFpsSample >= 1000) {
        measuredFps = Math.min(120, Math.round((frameCount * 1000) / Math.max(1, now - lastFpsSample)));
        frameCount = 0;
        lastFpsSample = now;
      }

      if (now - lastTelemetryPush >= 600) {
        lastTelemetryPush = now;
        const qual = typeof video.getVideoPlaybackQuality === 'function' ? video.getVideoPlaybackQuality() : null;
        const dropped = qual?.droppedVideoFrames || 0;
        const total = qual?.totalVideoFrames || 0;
        const net = readNetworkMetrics(video, currentVariant?.bitrateKbps);
        const budget = getFrameBudgetMs(measuredFps || 30);

        let throttleReason: string | null = null;
        if (pipeline === 'webgl2_shader') {
          const evalRes = perfCtrlRef.current.evaluate(processMs, measuredFps, dropped, enhancement);
          if (evalRes.nextSettings) {
            setEnhancement(evalRes.nextSettings);
            throttleReason = evalRes.reason;
          }
        }

        setTelemetry((prev) => ({
          nativeWidth: video.videoWidth || 0,
          nativeHeight: video.videoHeight || 0,
          outputWidth: outW || video.videoWidth || 0,
          outputHeight: outH || video.videoHeight || 0,
          nativeFps: measuredFps || 30,
          renderFps: measuredFps || 30,
          droppedFrames: dropped,
          totalFrames: total,
          frameProcessMs: processMs,
          frameBudgetMs: budget,
          bufferAheadSec: net.bufferAheadSec,
          estimatedBandwidthMbps: net.estimatedBandwidthMbps,
          estimatedDataMbPerHour: net.estimatedDataMbPerHour,
          pipeline,
          corsRestricted,
          autoThrottledReason: throttleReason ?? prev.autoThrottledReason,
        }));
      }

      rafId = requestAnimationFrame(tick);
    };

    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [enhancement, enhancementActive, currentVariant?.bitrateKbps]);

  // Load parsed cues when primary/secondary subtitle selected (supports bilingual dual subtitles & SRT/VTT export)
  useEffect(() => {
    const loadTrack = async (id: string, setter: (cues: ParsedCue[]) => void) => {
      if (id === 'off') {
        setter([]);
        return;
      }
      if (customSubTrack && id === customSubTrack.id) {
        setter(customSubTrack.cues);
        return;
      }
      const sub = source.subtitles.find((s) => s.id === id);
      if (!sub) {
        setter([]);
        return;
      }
      try {
        const res = await fetch(`/api/v1/subtitles/proxy?url=${encodeURIComponent(sub.url)}`);
        if (!res.ok) return;
        const txt = await res.text();
        setter(parseVttOrSrt(txt));
      } catch {
        setter([]);
      }
    };
    void loadTrack(activeSubId, setPrimaryCues);
    void loadTrack(secondarySubId, setSecondaryCues);
  }, [activeSubId, secondarySubId, source.subtitles, customSubTrack]);

  // Automatic failover: first try next compatible variant of current source, then next source (no infinite loops)
  const failedKeysRef = useRef<Set<string>>(new Set());
  const handleSourceFailover = useCallback(() => {
    const curTime = videoRef.current?.currentTime || 0;
    const curKey = `${source.id}:${variantIdx}`;
    failedKeysRef.current.add(curKey);

    if (variantIdx + 1 < source.variants.length && !failedKeysRef.current.has(`${source.id}:${variantIdx + 1}`)) {
      resumeAtRef.current = curTime;
      const nextVar = source.variants[variantIdx + 1];
      setVariantIdx((prev) => prev + 1);
      showTempNotice(`Variante anterior indisponível. Alternado automaticamente para ${nextVar.label}.`);
      return;
    }
    const nextIdx = details.sources.findIndex((s) => s.id === source.id) + 1;
    if (nextIdx > 0 && nextIdx < details.sources.length && !failedKeysRef.current.has(`${details.sources[nextIdx].id}:0`)) {
      resumeAtRef.current = curTime;
      const fallback = details.sources[nextIdx];
      setSource(fallback);
      setVariantIdx(0);
      showTempNotice(`Fonte anterior falhou. Alternado automaticamente para ${fallback.providerName}.`);
    } else {
      setIsBuffering(false);
      setErrorMsg('Não foi possível reproduzir esta fonte no momento. Tente outra variante ou verifique sua conexão.');
    }
  }, [details.sources, showTempNotice, source.id, source.variants, variantIdx]);

  // Video event listeners & progress saving every 10s
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    const onPlay = () => {
      setIsPlaying(true);
      setIsBuffering(false);
      emitPartySync(true, video.currentTime, video.playbackRate);
    };
    const onPause = () => {
      setIsPlaying(false);
      if (video.duration > 10) {
        void savePlaybackProgress(details, video.currentTime, video.duration);
      }
      emitPartySync(false, video.currentTime, video.playbackRate);
    };
    const onTimeUpdate = () => {
      setCurrentTime(video.currentTime);
      if (video.buffered.length > 0) {
        setBufferedEnd(video.buffered.end(video.buffered.length - 1));
      }
      if (video.duration > 15 && Math.floor(video.currentTime) % 10 === 0) {
        void savePlaybackProgress(
          details,
          video.currentTime,
          video.duration,
          activeEpisode?.seasonNumber,
          activeEpisode?.episodeNumber,
        );
      }
      // 80% Next Episode Prefetch (respects Eco Mode & Save-Data)
      if (
        nextEpisode &&
        nextEpisode.sources?.[0]?.variants?.[0]?.url &&
        video.duration > 30 &&
        video.currentTime / video.duration >= 0.8 &&
        prefetchedNextEpRef.current !== nextEpisode.id
      ) {
        prefetchedNextEpRef.current = nextEpisode.id;
        prefetcher.prefetchNextEpisodeUrl(nextEpisode.sources[0].variants[0].url);
      }
    };
    const onLoadedMeta = () => {
      setDuration(video.duration || 0);
      setIsBuffering(false);
    };
    const onWaiting = () => setIsBuffering(true);
    const onPlaying = () => setIsBuffering(false);
    const onError = () => handleSourceFailover();

    video.addEventListener('play', onPlay);
    video.addEventListener('pause', onPause);
    video.addEventListener('timeupdate', onTimeUpdate);
    video.addEventListener('loadedmetadata', onLoadedMeta);
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('playing', onPlaying);
    video.addEventListener('error', onError);

    return () => {
      if (video.duration > 10) {
        void savePlaybackProgress(details, video.currentTime, video.duration);
      }
      video.removeEventListener('play', onPlay);
      video.removeEventListener('pause', onPause);
      video.removeEventListener('timeupdate', onTimeUpdate);
      video.removeEventListener('loadedmetadata', onLoadedMeta);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('playing', onPlaying);
      video.removeEventListener('error', onError);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [details, handleSourceFailover, savePlaybackProgress]);

  // Apply subtitle track selection & sync offset
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = video.textTracks;
    for (let i = 0; i < tracks.length; i++) {
      const tr = tracks[i];
      tr.mode = tr.id === activeSubId ? 'showing' : 'hidden';
    }
  }, [activeSubId, source.subtitles, customSubTrack]);

  // Sleep timer
  useEffect(() => {
    if (sleepTimeoutRef.current) window.clearTimeout(sleepTimeoutRef.current);
    if (sleepMinutes > 0) {
      sleepTimeoutRef.current = window.setTimeout(() => {
        videoRef.current?.pause();
        setSleepMinutes(0);
        showTempNotice('Temporizador de desligamento pausou a reprodução.');
      }, sleepMinutes * 60_000);
    }
    return () => {
      if (sleepTimeoutRef.current) window.clearTimeout(sleepTimeoutRef.current);
    };
  }, [sleepMinutes, showTempNotice]);

  // Watch Party WebSocket connection
  const connectWatchParty = useCallback(
    (code: string) => {
      const cleanCode = code.trim().toUpperCase();
      if (!cleanCode) return;
      if (wsRef.current) wsRef.current.close();
      setPartyStatus('connecting');

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/watch-party?room=${encodeURIComponent(cleanCode)}&name=${encodeURIComponent(activeProfile.name)}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        setPartyCode(cleanCode);
        setPartyStatus('connected');
      };

      ws.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data as string) as {
            type: string;
            memberId?: string;
            state?: WatchPartyState;
            isPlaying?: boolean;
            currentTime?: number;
            playbackRate?: number;
            members?: WatchPartyState['members'];
            hostId?: string;
            message?: WatchPartyState['messages'][number] | string;
          };

          if (data.type === 'init' && data.state) {
            setMyMemberId(data.memberId || '');
            setPartyState(data.state);
            const v = videoRef.current;
            if (v && data.state.currentTime > 0) {
              isRemoteSyncRef.current = true;
              v.currentTime = data.state.currentTime;
              v.playbackRate = data.state.playbackRate;
              if (data.state.isPlaying) void v.play().catch(() => {});
              else v.pause();
              setTimeout(() => (isRemoteSyncRef.current = false), 300);
            }
          } else if (data.type === 'sync') {
            const v = videoRef.current;
            if (v) {
              isRemoteSyncRef.current = true;
              if (typeof data.currentTime === 'number' && Math.abs(v.currentTime - data.currentTime) > 1.2) {
                v.currentTime = data.currentTime;
              }
              if (typeof data.playbackRate === 'number') {
                v.playbackRate = data.playbackRate;
                setPlaybackRate(data.playbackRate);
              }
              if (data.isPlaying) void v.play().catch(() => {});
              else v.pause();
              setTimeout(() => (isRemoteSyncRef.current = false), 300);
            }
          } else if (data.type === 'presence' && data.members) {
            setPartyState((prev) => (prev ? { ...prev, members: data.members!, hostId: data.hostId || prev.hostId } : prev));
          } else if (data.type === 'chat' && data.message && typeof data.message === 'object') {
            const incomingMsg = data.message;
            setPartyState((prev) => {
              if (!prev) return prev;
              if (prev.messages.some((m) => m.id === incomingMsg.id)) return prev; // idempotent
              return { ...prev, messages: [...prev.messages, incomingMsg] };
            });
          } else if (data.type === 'closed' || data.type === 'error') {
            showTempNotice(typeof data.message === 'string' ? data.message : 'Sala encerrada.');
            setPartyStatus('idle');
            setPartyState(null);
          }
        } catch {
          // ignore malformed
        }
      };

      ws.onclose = () => {
        setPartyStatus((prev) => (prev === 'connected' ? 'idle' : prev));
      };
    },
    [activeProfile.name, showTempNotice],
  );

  useEffect(() => {
    if (initialWatchPartyCode) {
      connectWatchParty(initialWatchPartyCode);
    }
    return () => {
      wsRef.current?.close();
    };
  }, [initialWatchPartyCode, connectWatchParty]);

  const isPartyHost = Boolean(partyState && myMemberId && partyState.hostId === myMemberId);

  const emitPartySync = (playing: boolean, time: number, rate: number) => {
    if (isRemoteSyncRef.current || !isPartyHost) return;
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ type: 'sync', isPlaying: playing, currentTime: time, playbackRate: rate }));
    }
  };

  const handleCreatePartyInsidePlayer = async () => {
    try {
      const created = await luminaApi.createWatchParty(details.id, details.title, activeProfile.name);
      connectWatchParty(created.roomCode);
    } catch {
      showTempNotice('Falha ao criar sala Watch Party.');
    }
  };

  const sendChatMessage = (text?: string, reaction?: string) => {
    if (wsRef.current?.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'chat', text: text ?? chatText, reaction }));
    if (!reaction) setChatText('');
  };

  // Controls visibility auto-hide
  const revealControls = useCallback(() => {
    setControlsVisible(true);
    if (hideTimerRef.current) window.clearTimeout(hideTimerRef.current);
    hideTimerRef.current = window.setTimeout(() => {
      if (isPlaying && activePanel === 'none') {
        setControlsVisible(false);
      }
    }, 3200);
  }, [activePanel, isPlaying]);

  // Player actions
  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play().catch(() => {});
    else v.pause();
  }, []);

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v) return;
      const next = Math.min(v.duration || 0, Math.max(0, v.currentTime + delta));
      v.currentTime = next;
      setCurrentTime(next);
      emitPartySync(!v.paused, next, v.playbackRate);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isPartyHost],
  );

  const seekTo = (time: number) => {
    const v = videoRef.current;
    if (!v) return;
    v.currentTime = time;
    setCurrentTime(time);
    emitPartySync(!v.paused, time, v.playbackRate);
  };

  const toggleFullscreen = useCallback(async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  }, []);

  const togglePiP = useCallback(async () => {
    const v = videoRef.current;
    if (!v || !document.pictureInPictureEnabled) return;
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else await v.requestPictureInPicture();
    } catch {
      // ignore PiP rejection
    }
  }, []);

  // Keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (locked) return;
      revealControls();
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowRight' || e.key.toLowerCase() === 'l') {
        e.preventDefault();
        seekBy(10);
      } else if (e.key === 'ArrowLeft' || e.key.toLowerCase() === 'j') {
        e.preventDefault();
        seekBy(-10);
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        if (videoRef.current) {
          videoRef.current.muted = !videoRef.current.muted;
          setMuted(videoRef.current.muted);
        }
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const nextVol = Math.min(1, volume + 0.1);
        setVolume(nextVol);
        if (videoRef.current) videoRef.current.volume = nextVol;
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        const nextVol = Math.max(0, volume - 0.1);
        setVolume(nextVol);
        if (videoRef.current) videoRef.current.volume = nextVol;
      } else if (e.key === 'Escape' && !document.fullscreenElement) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [locked, onClose, revealControls, seekBy, toggleFullscreen, togglePlay, volume]);

  // Handle user local subtitle upload (.vtt / .srt)
  const handleUploadSubtitle = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    let text = await file.text();
    const cues = parseVttOrSrt(text);
    if (!text.trim().startsWith('WEBVTT')) {
      text = 'WEBVTT\n\n' + text.replace(/\r+/g, '').replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    }
    const blobUrl = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
    setCustomSubTrack({ id: 'custom-sub', label: file.name, url: blobUrl, cues });
    setActiveSubId('custom-sub');
    showTempNotice(`Legenda "${file.name}" carregada (${cues.length} falas).`);
  };

  const cssFilterStr = useMemo(
    () => (telemetry.pipeline === 'css_hardware_fallback' ? buildCssHardwareFilter(enhancement) : 'none'),
    [enhancement, telemetry.pipeline],
  );
  const usingWebGLCanvas = enhancementActive && telemetry.pipeline === 'webgl2_shader';
  const activePrimaryText = useMemo(
    () => findActiveCueText(primaryCues, currentTime + subOffsetSec),
    [primaryCues, currentTime, subOffsetSec],
  );
  const activeSecondaryText = useMemo(
    () => findActiveCueText(secondaryCues, currentTime + subOffsetSec),
    [secondaryCues, currentTime, subOffsetSec],
  );
  const verifiedIntro = activeEpisode?.introSkipWindow?.verified
    ? activeEpisode.introSkipWindow
    : details.introSkipWindow?.verified
      ? details.introSkipWindow
      : null;

  const progressPct = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPct = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  const subFontPx =
    activeProfile.subtitleSize === 'sm' ? '14px' : activeProfile.subtitleSize === 'lg' ? '22px' : activeProfile.subtitleSize === 'xl' ? '28px' : '18px';

  if (officialEmbedUrl) {
    return (
      <div className="fixed inset-0 z-50 bg-black flex flex-col overflow-hidden select-none">
        <div className="h-16 px-5 bg-[#0D1017] border-b border-[#282E3A] flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={onClose}
              className="w-10 h-10 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">{details.title}</h2>
              <p className="text-xs text-[#A8ADBD] truncate">
                {source.providerName} · Player Oficial Incorporado · {source.license.name}
              </p>
            </div>
          </div>
          {(source.license.sourceUrl || details.sourceUrl) && (
            <a
              href={source.license.sourceUrl || details.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-[#A58AFF] shrink-0"
            >
              Abrir na origem
            </a>
          )}
        </div>
        <div className="flex-1 bg-black relative">
          <iframe
            src={officialEmbedUrl}
            title={details.title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className="w-full h-full border-0"
          />
        </div>
      </div>
    );
  }

  return (
    <div
      ref={containerRef}
      onMouseMove={revealControls}
      className="fixed inset-0 z-50 bg-black flex overflow-hidden select-none"
    >
      {/* Dynamic subtitle styling */}
      <style>{`
        video::cue {
          color: ${activeProfile.subtitleColor || '#FFFFFF'};
          font-size: ${subFontPx};
          background-color: rgba(7, 8, 12, ${activeProfile.subtitleBgOpacity ?? 0.72});
          font-family: "Inter", sans-serif;
          text-shadow: 0 1px 4px rgba(0, 0, 0, 0.9);
        }
      `}</style>

      {/* Main Video Stage */}
      <div className="relative flex-1 bg-black flex items-center justify-center overflow-hidden">
        <video
          ref={videoRef}
          playsInline
          onClick={() => !locked && togglePlay()}
          onDoubleClick={() => !locked && void toggleFullscreen()}
          style={{
            filter: !usingWebGLCanvas && !enhancement.splitCompare ? cssFilterStr : 'none',
            opacity: usingWebGLCanvas ? 0 : 1,
          }}
          className="w-full h-full object-contain bg-black"
        >
          {secondarySubId === 'off' &&
            source.subtitles.map((sub) => (
              <track
                key={sub.id}
                id={sub.id}
                kind="subtitles"
                label={sub.label}
                srcLang={sub.language}
                src={`/api/v1/subtitles/proxy?url=${encodeURIComponent(sub.url)}`}
              />
            ))}
          {secondarySubId === 'off' && customSubTrack && (
            <track
              id={customSubTrack.id}
              kind="subtitles"
              label={customSubTrack.label}
              srcLang="pt"
              src={customSubTrack.url}
              default
            />
          )}
        </video>

        {/* WebGL2 Real-Time Enhanced Canvas Overlay */}
        <canvas
          ref={canvasRef}
          onClick={() => !locked && togglePlay()}
          onDoubleClick={() => !locked && void toggleFullscreen()}
          className={`absolute inset-0 w-full h-full object-contain pointer-events-auto transition-opacity ${
            usingWebGLCanvas ? 'opacity-100' : 'opacity-0 pointer-events-none'
          }`}
        />

        {/* CSS Hardware Split-Screen Comparison Overlay when CORS blocks WebGL texImage2D */}
        {enhancementActive && !usingWebGLCanvas && enhancement.splitCompare && (
          <div
            className="absolute inset-0 pointer-events-none"
            style={{
              backdropFilter: cssFilterStr,
              WebkitBackdropFilter: cssFilterStr,
              clipPath: `inset(0 0 0 ${enhancement.splitPosition}%)`,
            }}
          >
            <div
              className="absolute top-0 bottom-0 w-0.5 bg-white/90 shadow"
              style={{ left: `${enhancement.splitPosition}%` }}
            />
          </div>
        )}

        {/* Split-Screen Labels */}
        {enhancementActive && enhancement.splitCompare && (
          <div className="absolute top-20 inset-x-0 z-20 flex justify-between px-8 pointer-events-none text-[11px] font-semibold">
            <span className="px-2.5 py-1 rounded bg-black/75 border border-[#282E3A] text-[#A8ADBD]">Original</span>
            <span className="px-2.5 py-1 rounded bg-[#7755FF]/85 text-white">LUMINA AI ({enhancement.mode})</span>
          </div>
        )}

        {/* Bilingual Dual Subtitle Overlay (active when secondary subtitle is enabled) */}
        {secondarySubId !== 'off' && (activePrimaryText || activeSecondaryText) && (
          <div className="absolute bottom-24 inset-x-8 z-20 flex flex-col items-center gap-1 pointer-events-none text-center">
            {activeSecondaryText && (
              <span
                className="px-3 py-1 rounded-md text-xs sm:text-sm text-[#F5B942]"
                style={{ backgroundColor: `rgba(7,8,12,${activeProfile.subtitleBgOpacity ?? 0.72})` }}
              >
                {activeSecondaryText}
              </span>
            )}
            {activePrimaryText && (
              <span
                className="px-3.5 py-1.5 rounded-md font-medium whitespace-pre-line"
                style={{
                  color: activeProfile.subtitleColor || '#FFFFFF',
                  fontSize: subFontPx,
                  backgroundColor: `rgba(7,8,12,${activeProfile.subtitleBgOpacity ?? 0.72})`,
                }}
              >
                {activePrimaryText}
              </span>
            )}
          </div>
        )}

        {/* Resume vs Restart Prompt (Etapa 4) */}
        {resumePromptSec > 15 && (
          <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 px-4 py-3 rounded-xl bg-[#0D1017]/95 border border-[#7755FF] shadow-2xl flex flex-wrap items-center gap-3 text-xs">
            <span className="text-white font-medium">
              Retomar de <span className="font-mono text-[#A58AFF]">{formatTime(resumePromptSec)}</span>?
            </span>
            <button
              type="button"
              onClick={() => {
                seekTo(resumePromptSec);
                setResumePromptSec(0);
              }}
              className="px-3 py-1.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white font-semibold cursor-pointer"
            >
              Continuar
            </button>
            <button
              type="button"
              onClick={() => {
                seekTo(0);
                setResumePromptSec(0);
              }}
              className="px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white cursor-pointer"
            >
              Reiniciar do início
            </button>
          </div>
        )}

        {/* Buffering indicator */}
        {isBuffering && !errorMsg && (
          <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
            <div className="p-4 rounded-full bg-[#07080C]/75 border border-[#282E3A]">
              <Loader2 className="w-8 h-8 animate-spin text-[#7755FF]" />
            </div>
          </div>
        )}

        {/* Notice toast */}
        {noticeMsg && (
          <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-lg bg-[#141821]/95 border border-[#7755FF]/60 text-xs text-white shadow-xl">
            {noticeMsg}
          </div>
        )}

        {/* Error Recovery overlay */}
        {errorMsg && (
          <div className="absolute inset-0 z-30 bg-[#07080C]/90 flex items-center justify-center p-6">
            <div className="max-w-md w-full bg-[#141821] border border-[#282E3A] rounded-2xl p-6 space-y-4 text-center">
              <AlertCircle className="w-10 h-10 text-[#F05252] mx-auto" />
              <h3 className="font-display text-lg font-bold text-white">Falha na reprodução</h3>
              <p className="text-sm text-[#A8ADBD]">{errorMsg}</p>
              <div className="flex items-center justify-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => {
                    setErrorMsg(null);
                    setActivePanel('sources');
                  }}
                  className="px-4 py-2 rounded-lg bg-[#7755FF] text-white text-xs font-semibold cursor-pointer"
                >
                  Trocar fonte
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-2 rounded-lg bg-[#1B202B] text-[#A8ADBD] text-xs font-medium cursor-pointer"
                >
                  Voltar
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Screen Lock Floating Unlock */}
        {locked && (
          <button
            type="button"
            onClick={() => setLocked(false)}
            className="absolute top-6 right-6 z-30 inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#141821]/90 border border-[#7755FF] text-xs font-semibold text-white cursor-pointer"
          >
            <Unlock className="w-4 h-4" />
            Desbloquear tela
          </button>
        )}

        {/* Top Bar Overlay */}
        {!locked && (
          <div
            className={`absolute inset-x-0 top-0 z-20 p-5 bg-gradient-to-b from-black/85 via-black/40 to-transparent flex items-center justify-between gap-4 transition-opacity duration-200 ${
              controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={onClose}
                className="w-10 h-10 rounded-lg bg-[#141821]/80 border border-[#282E3A] hover:border-[#7755FF] text-white inline-flex items-center justify-center shrink-0 cursor-pointer"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <h2 className="font-display text-base sm:text-lg font-bold text-white truncate">
                  {details.title}
                  {activeEpisode && (
                    <span className="text-[#A58AFF] font-normal text-sm ml-2">
                      T{String(activeEpisode.seasonNumber).padStart(2, '0')}E{String(activeEpisode.episodeNumber).padStart(2, '0')} · {activeEpisode.title}
                    </span>
                  )}
                </h2>
                <p className="text-xs text-[#A8ADBD] truncate tabular-nums">
                  {source.providerName} · {currentVariant?.label} · {source.license.name}
                  {enhancementActive ? ` · AI: ${enhancement.mode.toUpperCase()}` : ''}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {nextEpisode && nextEpisode.sources?.[0] && onSelectEpisode && (
                <button
                  type="button"
                  onClick={() => onSelectEpisode(nextEpisode, nextEpisode.sources![0])}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#25D995]/20 border border-[#25D995]/60 hover:bg-[#25D995] hover:text-[#07080C] text-[#25D995] text-xs font-semibold cursor-pointer transition-colors"
                >
                  <SkipForward className="w-4 h-4" />
                  <span className="hidden sm:inline">
                    Próx. E{String(nextEpisode.episodeNumber).padStart(2, '0')}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setActivePanel((p) => (p === 'party' ? 'none' : 'party'))}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-medium cursor-pointer ${
                  activePanel === 'party' || partyState
                    ? 'bg-[#7755FF] border-[#7755FF] text-white'
                    : 'bg-[#141821]/80 border-[#282E3A] text-white hover:border-[#7755FF]'
                }`}
              >
                <Users className="w-4 h-4" />
                <span className="hidden sm:inline">{partyState ? `Sala ${partyState.roomCode}` : 'Watch Party'}</span>
              </button>
              <button
                type="button"
                title="Estatísticas técnicas"
                onClick={() => setActivePanel((p) => (p === 'stats' ? 'none' : 'stats'))}
                className="w-9 h-9 rounded-lg bg-[#141821]/80 border border-[#282E3A] hover:border-[#7755FF] text-white inline-flex items-center justify-center cursor-pointer"
              >
                <Activity className="w-4 h-4" />
              </button>
              <button
                type="button"
                title="Bloquear tela"
                onClick={() => setLocked(true)}
                className="w-9 h-9 rounded-lg bg-[#141821]/80 border border-[#282E3A] hover:border-[#7755FF] text-white inline-flex items-center justify-center cursor-pointer"
              >
                <Lock className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}

        {/* Verified-Only Skip Intro Button (never invents unverified intro timestamps) */}
        {!locked && controlsVisible && verifiedIntro && currentTime >= verifiedIntro.startSec && currentTime < verifiedIntro.endSec && (
          <button
            type="button"
            onClick={() => seekTo(verifiedIntro.endSec)}
            className="absolute right-6 bottom-28 z-20 px-4 py-2 rounded-lg bg-[#141821]/90 border border-[#7755FF] text-xs font-semibold text-white cursor-pointer"
          >
            Pular abertura
          </button>
        )}

        {/* Next Episode Floating Prompt near end (>= 92%) */}
        {!locked && nextEpisode && nextEpisode.sources?.[0] && onSelectEpisode && duration > 30 && currentTime / duration >= 0.92 && (
          <div className="absolute right-6 bottom-28 z-20 p-3.5 rounded-xl bg-[#0D1017]/95 border border-[#7755FF] shadow-2xl flex items-center gap-3">
            <div className="text-xs">
              <p className="text-[#A8ADBD]">Próximo episódio</p>
              <p className="text-white font-semibold">
                T{String(nextEpisode.seasonNumber).padStart(2, '0')}E{String(nextEpisode.episodeNumber).padStart(2, '0')} · {nextEpisode.title}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onSelectEpisode(nextEpisode, nextEpisode.sources![0])}
              className="px-3.5 py-2 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer shrink-0"
            >
              Assistir agora
            </button>
          </div>
        )}

        {/* Technical Stats Overlay */}
        {activePanel === 'stats' && (
          <div className="absolute top-20 left-6 z-20 w-76 p-4 rounded-xl bg-[#0D1017]/95 border border-[#282E3A] font-mono text-[11px] text-[#A8ADBD] space-y-1.5 tabular-nums">
            <div className="flex justify-between text-white font-semibold pb-1 border-b border-[#282E3A]">
              <span>Estatísticas Técnicas</span>
              <button type="button" onClick={() => setActivePanel('none')} className="text-[#777F91] hover:text-white cursor-pointer">
                ✕
              </button>
            </div>
            <div>Provedor: {source.providerName}</div>
            <div>Formato: {currentVariant?.format.toUpperCase()} ({source.codec})</div>
            <div>Resolução: {telemetry.nativeWidth}×{telemetry.nativeHeight} → {telemetry.outputWidth}×{telemetry.outputHeight}</div>
            <div>FPS / Drop: {telemetry.renderFps} fps ({telemetry.droppedFrames} descartados)</div>
            <div>Pipeline: {telemetry.pipeline}</div>
            <div>Buffer à frente: {telemetry.bufferAheadSec}s</div>
            <div>Velocidade: {playbackRate}x</div>
            <div>Codecs: {[codecSupport.h264 && 'H.264', codecSupport.vp9 && 'VP9', codecSupport.av1 && 'AV1', codecSupport.hevc && 'HEVC', codecSupport.hls && 'HLS', codecSupport.dash && 'DASH'].filter(Boolean).join(', ')}</div>
          </div>
        )}

        {/* Bottom Control Bar */}
        {!locked && (
          <div
            className={`absolute inset-x-0 bottom-0 z-20 px-5 pb-5 pt-12 bg-gradient-to-t from-black/92 via-black/55 to-transparent space-y-3 transition-opacity duration-200 ${
              controlsVisible ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            {/* Scrubbable Progress Bar */}
            <div className="relative h-2 rounded-full bg-[#282E3A] cursor-pointer group">
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-[#777F91]/50"
                style={{ width: `${bufferedPct}%` }}
              />
              <div
                className="absolute inset-y-0 left-0 rounded-full bg-[#7755FF]"
                style={{ width: `${progressPct}%` }}
              />
              <input
                type="range"
                aria-label="Linha do tempo"
                min={0}
                max={duration || 100}
                step={0.5}
                value={currentTime}
                onChange={(e) => seekTo(Number(e.target.value))}
                className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
              />
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Left playback controls */}
              <div className="flex items-center gap-2 sm:gap-3">
                <button
                  type="button"
                  aria-label={isPlaying ? 'Pausar' : 'Reproduzir'}
                  onClick={togglePlay}
                  className="w-10 h-10 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white inline-flex items-center justify-center cursor-pointer"
                >
                  {isPlaying ? <Pause className="w-5 h-5 fill-current" /> : <Play className="w-5 h-5 fill-current" />}
                </button>
                <button
                  type="button"
                  aria-label="Retroceder 10 segundos"
                  onClick={() => seekBy(-10)}
                  className="w-9 h-9 rounded-lg hover:bg-white/10 text-white inline-flex items-center justify-center cursor-pointer"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  aria-label="Avançar 10 segundos"
                  onClick={() => seekBy(10)}
                  className="w-9 h-9 rounded-lg hover:bg-white/10 text-white inline-flex items-center justify-center cursor-pointer"
                >
                  <RotateCw className="w-4 h-4" />
                </button>

                {/* Volume */}
                <div className="hidden sm:flex items-center gap-2">
                  <button
                    type="button"
                    aria-label={muted ? 'Ativar som' : 'Silenciar'}
                    onClick={() => {
                      if (!videoRef.current) return;
                      videoRef.current.muted = !videoRef.current.muted;
                      setMuted(videoRef.current.muted);
                    }}
                    className="w-8 h-8 rounded-lg hover:bg-white/10 text-white inline-flex items-center justify-center cursor-pointer"
                  >
                    {muted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
                  </button>
                  <input
                    type="range"
                    aria-label="Volume"
                    min={0}
                    max={1}
                    step={0.05}
                    value={muted ? 0 : volume}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      setVolume(val);
                      setMuted(val === 0);
                      if (videoRef.current) {
                        videoRef.current.volume = val;
                        videoRef.current.muted = val === 0;
                      }
                    }}
                    className="w-20 accent-[#7755FF]"
                  />
                </div>

                <span className="font-mono text-xs text-[#A8ADBD] tabular-nums">
                  {formatTime(currentTime)} / {formatTime(duration)}
                </span>
              </div>

              {/* Right controls */}
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => setActivePanel((p) => (p === 'subtitles' ? 'none' : 'subtitles'))}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium cursor-pointer ${
                    activePanel === 'subtitles' || activeSubId !== 'off'
                      ? 'bg-[#7755FF]/25 text-[#A58AFF]'
                      : 'hover:bg-white/10 text-white'
                  }`}
                >
                  <Captions className="w-4 h-4" />
                  <span className="hidden md:inline">Legendas</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActivePanel((p) => (p === 'sources' ? 'none' : 'sources'))}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium cursor-pointer ${
                    activePanel === 'sources' ? 'bg-[#7755FF]/25 text-[#A58AFF]' : 'hover:bg-white/10 text-white'
                  }`}
                >
                  <Layers className="w-4 h-4" />
                  <span className="hidden md:inline">Fontes</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActivePanel((p) => (p === 'ai' ? 'none' : 'ai'))}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-semibold cursor-pointer ${
                    activePanel === 'ai' || enhancementActive || audioDsp.preset !== 'original'
                      ? 'bg-[#7755FF] text-white'
                      : 'hover:bg-white/10 text-white'
                  }`}
                >
                  <Sparkles className="w-4 h-4" />
                  <span className="hidden md:inline">AI & Áudio</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActivePanel((p) => (p === 'settings' ? 'none' : 'settings'))}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium cursor-pointer ${
                    activePanel === 'settings' ? 'bg-[#7755FF]/25 text-[#A58AFF]' : 'hover:bg-white/10 text-white'
                  }`}
                >
                  <Settings className="w-4 h-4" />
                  <span className="hidden md:inline">Qualidade</span>
                </button>

                <button
                  type="button"
                  title="Picture-in-Picture"
                  onClick={() => void togglePiP()}
                  className="w-9 h-9 rounded-lg hover:bg-white/10 text-white inline-flex items-center justify-center cursor-pointer"
                >
                  <PictureInPicture2 className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  title="Tela cheia"
                  onClick={() => void toggleFullscreen()}
                  className="w-9 h-9 rounded-lg hover:bg-white/10 text-white inline-flex items-center justify-center cursor-pointer"
                >
                  {isFullscreen ? <Minimize className="w-4 h-4" /> : <Maximize className="w-4 h-4" />}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Popover Panels: Settings / Subtitles / Sources */}
        {activePanel === 'settings' && (
          <div className="absolute right-5 bottom-24 z-30 w-72 p-4 rounded-xl bg-[#0D1017]/95 border border-[#282E3A] space-y-4 shadow-2xl">
            <div className="space-y-2">
              <p className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Gauge className="w-3.5 h-3.5 text-[#A58AFF]" />
                Velocidade
              </p>
              <div className="grid grid-cols-4 gap-1.5">
                {SPEEDS.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => {
                      setPlaybackRate(sp);
                      if (videoRef.current) videoRef.current.playbackRate = sp;
                      emitPartySync(isPlaying, currentTime, sp);
                    }}
                    className={`py-1.5 rounded-md text-xs font-mono cursor-pointer ${
                      playbackRate === sp ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD] hover:text-white'
                    }`}
                  >
                    {sp}x
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-white">Qualidade disponível</p>
              {hlsLevels.length > 0 ? (
                <div className="space-y-1">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedHlsLevel(-1);
                      if (hlsRef.current) hlsRef.current.currentLevel = -1;
                    }}
                    className={`w-full text-left px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                      selectedHlsLevel === -1 ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                    }`}
                  >
                    Automática (HLS Adaptativo)
                  </button>
                  {hlsLevels.map((lvl) => (
                    <button
                      key={lvl.index}
                      type="button"
                      onClick={() => {
                        setSelectedHlsLevel(lvl.index);
                        if (hlsRef.current) hlsRef.current.currentLevel = lvl.index;
                      }}
                      className={`w-full text-left px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                        selectedHlsLevel === lvl.index ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                      }`}
                    >
                      {lvl.height}p
                    </button>
                  ))}
                </div>
              ) : (
                <div className="space-y-1">
                  {source.variants.map((v, i) => (
                    <button
                      key={`${v.resolution}-${i}`}
                      type="button"
                      onClick={() => {
                        resumeAtRef.current = videoRef.current?.currentTime || 0;
                        setVariantIdx(i);
                      }}
                      className={`w-full text-left px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                        variantIdx === i ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                      }`}
                    >
                      {v.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-white flex items-center gap-1.5">
                <Moon className="w-3.5 h-3.5 text-[#A58AFF]" />
                Temporizador de desligamento
              </p>
              <div className="grid grid-cols-4 gap-1.5">
                {[0, 15, 30, 60].map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    onClick={() => setSleepMinutes(mins)}
                    className={`py-1.5 rounded-md text-xs cursor-pointer ${
                      sleepMinutes === mins ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                    }`}
                  >
                    {mins === 0 ? 'Off' : `${mins}m`}
                  </button>
                ))}
              </div>
            </div>
          </div>
        )}

        {activePanel === 'subtitles' && (
          <div className="absolute right-5 bottom-24 z-30 w-80 p-4 rounded-xl bg-[#0D1017]/95 border border-[#282E3A] space-y-4 shadow-2xl">
            <div className="space-y-1.5">
              <p className="text-xs font-semibold text-white">Faixa de legenda</p>
              <button
                type="button"
                onClick={() => setActiveSubId('off')}
                className={`w-full text-left px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                  activeSubId === 'off' ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                }`}
              >
                Desativadas
              </button>
              {source.subtitles.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => setActiveSubId(s.id)}
                  className={`w-full text-left px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                    activeSubId === s.id ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                  }`}
                >
                  {s.label} ({s.format.toUpperCase()})
                </button>
              ))}
              {customSubTrack && (
                <button
                  type="button"
                  onClick={() => setActiveSubId(customSubTrack.id)}
                  className={`w-full text-left px-3 py-1.5 rounded-lg text-xs cursor-pointer ${
                    activeSubId === customSubTrack.id ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                  }`}
                >
                  Arquivo local: {customSubTrack.label}
                </button>
              )}
              <label className="mt-2 flex items-center justify-center gap-2 w-full px-3 py-2 rounded-lg border border-dashed border-[#282E3A] hover:border-[#7755FF] text-xs text-[#A58AFF] cursor-pointer">
                <Upload className="w-3.5 h-3.5" />
                Enviar arquivo .VTT ou .SRT
                <input type="file" accept=".vtt,.srt" onChange={(e) => void handleUploadSubtitle(e)} className="hidden" />
              </label>
            </div>

            <div className="space-y-2 border-t border-[#282E3A] pt-3">
              <p className="text-xs font-semibold text-white">Aparência das legendas</p>
              <div className="grid grid-cols-4 gap-1.5">
                {(['sm', 'md', 'lg', 'xl'] as const).map((sz) => (
                  <button
                    key={sz}
                    type="button"
                    onClick={() => void updateActiveProfilePrefs({ subtitleSize: sz })}
                    className={`py-1 rounded-md text-xs uppercase cursor-pointer ${
                      activeProfile.subtitleSize === sz ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                    }`}
                  >
                    {sz}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2 pt-1">
                {['#FFFFFF', '#F5B942', '#25D995', '#A58AFF'].map((color) => (
                  <button
                    key={color}
                    type="button"
                    aria-label={`Cor da legenda ${color}`}
                    onClick={() => void updateActiveProfilePrefs({ subtitleColor: color })}
                    className={`w-6 h-6 rounded-full border-2 cursor-pointer ${
                      activeProfile.subtitleColor === color ? 'border-white scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: color }}
                  />
                ))}
                <span className="text-[11px] text-[#777F91] ml-auto font-mono">Sync {subOffsetSec}s</span>
              </div>
              <input
                type="range"
                min={-5}
                max={5}
                step={0.5}
                value={subOffsetSec}
                onChange={(e) => setSubOffsetSec(Number(e.target.value))}
                className="w-full accent-[#7755FF]"
              />

              {/* Bilingual Second Subtitle Track */}
              {source.subtitles.length > 1 && (
                <div className="space-y-1.5 pt-2 border-t border-[#282E3A]">
                  <p className="text-[11px] font-semibold text-white">2ª Legenda (Modo Bilíngue)</p>
                  <select
                    value={secondarySubId}
                    onChange={(e) => setSecondarySubId(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs text-white"
                  >
                    <option value="off">Desativada</option>
                    {source.subtitles.map((s) => (
                      <option key={`sec-${s.id}`} value={s.id}>
                        {s.label} ({s.language})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Export SRT / WebVTT */}
              {primaryCues.length > 0 && (
                <div className="flex items-center gap-2 pt-2 border-t border-[#282E3A]">
                  <button
                    type="button"
                    onClick={() => exportCuesToFile(primaryCues, details.title, 'srt')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-[11px] text-white cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    Exportar .SRT
                  </button>
                  <button
                    type="button"
                    onClick={() => exportCuesToFile(primaryCues, details.title, 'vtt')}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-[11px] text-white cursor-pointer"
                  >
                    <Download className="w-3 h-3" />
                    Exportar .VTT
                  </button>
                </div>
              )}
            </div>
          </div>
        )}

        {activePanel === 'ai' && (
          <LuminaAiPanel
            deviceProfile={deviceProfile}
            enhancement={enhancement}
            audioDsp={audioDsp}
            audioCorsRestricted={audioCorsRestricted}
            telemetry={telemetry}
            onChangeEnhancement={setEnhancement}
            onChangeAudio={setAudioDsp}
            onClose={() => setActivePanel('none')}
          />
        )}

        {activePanel === 'sources' && (
          <div className="absolute right-5 bottom-24 z-30 w-80 p-4 rounded-xl bg-[#0D1017]/95 border border-[#282E3A] space-y-2 shadow-2xl">
            <p className="text-xs font-semibold text-white">Trocar fonte (preserva posição)</p>
            {details.sources.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  resumeAtRef.current = videoRef.current?.currentTime || 0;
                  setSource(s);
                  setVariantIdx(0);
                  setActivePanel('none');
                  showTempNotice(`Fonte alterada para ${s.providerName}.`);
                }}
                className={`w-full text-left p-2.5 rounded-lg border text-xs cursor-pointer ${
                  s.id === source.id
                    ? 'bg-[#7755FF]/20 border-[#7755FF] text-white'
                    : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
                }`}
              >
                <div className="font-semibold text-white">{s.providerName}</div>
                <div className="text-[11px] text-[#A8ADBD]">
                  {s.bestResolution}p · {s.format.toUpperCase()} · Nota {s.score.total}/100
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Watch Party Sidebar */}
      {activePanel === 'party' && (
        <aside className="w-80 sm:w-96 bg-[#0D1017] border-l border-[#282E3A] flex flex-col shrink-0 z-30">
          <div className="p-4 border-b border-[#282E3A] flex items-center justify-between">
            <div>
              <h3 className="font-display text-sm font-bold text-white">Assistir Juntos (Watch Party)</h3>
              <p className="text-[11px] text-[#777F91]">Sincronização em tempo real via WebSockets</p>
            </div>
            <button
              type="button"
              onClick={() => setActivePanel('none')}
              className="text-xs text-[#777F91] hover:text-white cursor-pointer"
            >
              Fechar
            </button>
          </div>

          {!partyState ? (
            <div className="p-5 space-y-4 flex-1">
              <p className="text-xs text-[#A8ADBD] leading-relaxed">
                Crie uma sala privada para sincronizar Play, Pause e posição com amigos. Cada participante reproduz sua própria fonte autorizada.
              </p>
              <button
                type="button"
                onClick={() => void handleCreatePartyInsidePlayer()}
                className="w-full py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer"
              >
                Criar sala para este título
              </button>
              <div className="pt-3 border-t border-[#282E3A] space-y-2">
                <label className="text-xs text-[#A8ADBD] block">Ou entre com código de convite:</label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    placeholder="EX: A7K9P2"
                    value={joinCodeInput}
                    onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
                    className="flex-1 px-3 py-2 rounded-lg bg-[#141821] border border-[#282E3A] text-xs text-white font-mono uppercase focus:outline-none focus:border-[#7755FF]"
                  />
                  <button
                    type="button"
                    onClick={() => connectWatchParty(joinCodeInput)}
                    className="px-4 py-2 rounded-lg bg-[#1B202B] hover:bg-[#7755FF] text-xs font-semibold text-white cursor-pointer"
                  >
                    Entrar
                  </button>
                </div>
                {partyStatus === 'connecting' && <p className="text-xs text-[#A58AFF]">Conectando...</p>}
              </div>
            </div>
          ) : (
            <>
              <div className="p-3.5 bg-[#141821] border-b border-[#282E3A] space-y-2.5">
                <div className="flex items-center justify-between">
                  <div>
                    <span className="text-[11px] text-[#777F91] block">Código de convite</span>
                    <span className="font-mono text-base font-bold text-[#A58AFF] tracking-wider">{partyState.roomCode}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(partyState.roomCode);
                      setCopiedRoom(true);
                      setTimeout(() => setCopiedRoom(false), 1800);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#1B202B] text-xs text-white cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {copiedRoom ? 'Copiado' : 'Copiar'}
                  </button>
                </div>

                {/* Members */}
                <div className="space-y-1">
                  <span className="text-[11px] text-[#777F91]">Participantes ({partyState.members.length})</span>
                  <div className="flex flex-wrap gap-1.5">
                    {partyState.members.map((m) => (
                      <div
                        key={m.id}
                        className="inline-flex items-center gap-1 text-[11px] text-white bg-[#0D1017] border border-[#282E3A] px-2 py-1 rounded-md"
                      >
                        {m.isHost && <Crown className="w-3 h-3 text-[#F5B942]" />}
                        <span>{m.name}</span>
                        {isPartyHost && !m.isHost && (
                          <button
                            type="button"
                            title="Transferir anfitrião"
                            onClick={() =>
                              wsRef.current?.send(JSON.stringify({ type: 'transfer_host', targetMemberId: m.id }))
                            }
                            className="text-[10px] text-[#A58AFF] hover:underline ml-1 cursor-pointer"
                          >
                            Passar controle
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              {/* Live Chat Messages */}
              <div className="flex-1 overflow-y-auto lumina-scroll p-4 space-y-3">
                {partyState.messages.map((m) => (
                  <div key={m.id} className="space-y-0.5">
                    <div className="flex items-center gap-2 text-[11px]">
                      <span className="font-semibold text-[#A58AFF]">{m.senderName}</span>
                      <span className="text-[#777F91] tabular-nums">
                        {new Date(m.timestamp).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}
                      </span>
                    </div>
                    <p className="text-xs text-white/95 leading-relaxed break-words">
                      {m.reaction ? `${m.reaction} ${m.text}` : m.text}
                    </p>
                  </div>
                ))}
              </div>

              {/* Reactions + Chat Input */}
              <div className="p-3 border-t border-[#282E3A] space-y-2">
                <div className="flex items-center justify-between gap-1">
                  {['👏', '🔥', '😂', '😮', '❤️'].map((emoji) => (
                    <button
                      key={emoji}
                      type="button"
                      onClick={() => sendChatMessage('', emoji)}
                      className="flex-1 py-1 rounded-lg bg-[#141821] hover:bg-[#1B202B] text-sm cursor-pointer"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (chatText.trim()) sendChatMessage(chatText);
                  }}
                  className="flex gap-2"
                >
                  <input
                    type="text"
                    placeholder="Enviar mensagem..."
                    value={chatText}
                    onChange={(e) => setChatText(e.target.value)}
                    className="flex-1 px-3 py-2 rounded-lg bg-[#141821] border border-[#282E3A] text-xs text-white focus:outline-none focus:border-[#7755FF]"
                  />
                  <button
                    type="submit"
                    aria-label="Enviar mensagem"
                    className="w-9 h-9 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white inline-flex items-center justify-center cursor-pointer"
                  >
                    <Send className="w-4 h-4" />
                  </button>
                </form>
                {isPartyHost && (
                  <button
                    type="button"
                    onClick={() => wsRef.current?.send(JSON.stringify({ type: 'close_room' }))}
                    className="w-full py-1.5 text-[11px] text-[#F05252] hover:underline cursor-pointer"
                  >
                    Encerrar sala Watch Party
                  </button>
                )}
              </div>
            </>
          )}
        </aside>
      )}
    </div>
  );
};
