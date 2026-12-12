import React, { useState } from 'react';
import { Activity, RotateCcw, Sliders, Sparkles, Volume2, X } from 'lucide-react';
import type {
  AudioDspSettings,
  DeviceProfile,
  EnhancementSettings,
  LuminaAiMode,
  LuminaAudioPreset,
  PlaybackTelemetry,
} from '../shared/types.ts';
import { getPresetForMode } from '../engine/deviceAnalyzer.ts';
import { getAudioPreset } from '../engine/audioEngine.ts';

interface LuminaAiPanelProps {
  deviceProfile: DeviceProfile | null;
  enhancement: EnhancementSettings;
  audioDsp: AudioDspSettings;
  audioCorsRestricted: boolean;
  telemetry: PlaybackTelemetry;
  onChangeEnhancement: (next: EnhancementSettings) => void;
  onChangeAudio: (next: AudioDspSettings) => void;
  onClose: () => void;
}

const AI_MODES: { id: LuminaAiMode; label: string }[] = [
  { id: 'original', label: 'Original' },
  { id: 'eco', label: 'Eco' },
  { id: 'auto', label: 'Auto' },
  { id: 'balanced', label: 'Equilibrado' },
  { id: 'cinema', label: 'Cinema' },
  { id: 'ultra', label: 'Ultra' },
  { id: 'ai', label: 'IA' },
  { id: 'anime', label: 'Anime' },
  { id: 'custom', label: 'Custom' },
];

const AUDIO_PRESETS: { id: LuminaAudioPreset; label: string }[] = [
  { id: 'original', label: 'Original' },
  { id: 'cinema', label: 'Cinema' },
  { id: 'dialogue', label: 'Diálogo' },
  { id: 'night', label: 'Noturno' },
  { id: 'headphones', label: 'Fones' },
  { id: 'tv', label: 'TV' },
  { id: 'laptop', label: 'Notebook' },
  { id: 'music', label: 'Música' },
  { id: 'custom', label: 'Custom' },
];

const TIER_LABEL: Record<DeviceProfile['tier'], string> = {
  basic: 'Básico',
  intermediate: 'Intermediário',
  advanced: 'Avançado',
  high_performance: 'Alto Desempenho',
};

export const LuminaAiPanel: React.FC<LuminaAiPanelProps> = ({
  deviceProfile,
  enhancement,
  audioDsp,
  audioCorsRestricted,
  telemetry,
  onChangeEnhancement,
  onChangeAudio,
  onClose,
}) => {
  const [tab, setTab] = useState<'video' | 'audio' | 'telemetry'>('video');
  const tier = deviceProfile?.tier || 'intermediate';

  const patchVideo = (patch: Partial<EnhancementSettings>) => {
    onChangeEnhancement({ ...enhancement, ...patch, mode: patch.mode ?? 'custom' });
  };

  const patchAudio = (patch: Partial<AudioDspSettings>) => {
    onChangeAudio({ ...audioDsp, ...patch, preset: patch.preset ?? 'custom' });
  };

  const pipelineLabel =
    telemetry.pipeline === 'webgl2_shader'
      ? 'Shader WebGL2 em tempo real (GPU)'
      : telemetry.pipeline === 'css_hardware_fallback'
        ? 'Filtro CSS acelerado (CDN sem cabeçalho CORS para textura WebGL)'
        : 'Vídeo nativo sem processamento extra';

  return (
    <div className="absolute right-4 bottom-24 z-30 w-[340px] sm:w-[390px] max-h-[72vh] flex flex-col rounded-2xl bg-[#0D1017]/97 border border-[#282E3A] shadow-2xl overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 border-b border-[#282E3A] flex items-center justify-between gap-2 bg-[#141821]/80">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-[#A58AFF] shrink-0" />
          <span className="font-display text-xs font-bold text-white truncate">LUMINA AI ENGINE</span>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            title="Restaurar Original"
            onClick={() => {
              onChangeEnhancement(getPresetForMode('original', tier));
              onChangeAudio(getAudioPreset('original'));
            }}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#1B202B] hover:bg-[#7755FF] text-[10px] font-semibold text-white cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Restaurar Original
          </button>
          <button
            type="button"
            aria-label="Fechar painel AI"
            onClick={onClose}
            className="w-7 h-7 rounded-md hover:bg-[#1B202B] text-[#A8ADBD] hover:text-white inline-flex items-center justify-center cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Sub-tabs */}
      <div className="grid grid-cols-3 border-b border-[#282E3A] text-[11px] font-semibold">
        {(
          [
            ['video', 'Vídeo & GPU', Sliders],
            ['audio', 'Áudio DSP', Volume2],
            ['telemetry', 'Telemetria', Activity],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setTab(id)}
            className={`py-2.5 inline-flex items-center justify-center gap-1.5 border-b-2 cursor-pointer transition-colors ${
              tab === id
                ? 'border-[#7755FF] text-white bg-[#7755FF]/10'
                : 'border-transparent text-[#777F91] hover:text-white'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            {label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="p-4 overflow-y-auto lumina-scroll space-y-4 text-xs">
        {tab === 'video' && (
          <>
            <div className="p-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-[11px] text-[#A8ADBD] space-y-1">
              <div className="flex items-center justify-between">
                <span className="text-[#777F91]">Pipeline ativo:</span>
                <span className={telemetry.pipeline === 'webgl2_shader' ? 'text-[#25D995] font-semibold' : 'text-[#A58AFF] font-semibold'}>
                  {telemetry.pipeline === 'webgl2_shader' ? 'WebGL2 Shader' : telemetry.pipeline === 'css_hardware_fallback' ? 'CSS Hardware' : 'Nativo'}
                </span>
              </div>
              <p className="text-[10px] text-[#777F91] leading-snug">{pipelineLabel}</p>
              {telemetry.autoThrottledReason && (
                <p className="text-[10px] text-[#F5B942]">{telemetry.autoThrottledReason}</p>
              )}
            </div>

            {/* 9 Modes */}
            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-white">Modos de Qualidade (9 perfis)</span>
              <div className="grid grid-cols-3 gap-1.5">
                {AI_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => onChangeEnhancement(getPresetForMode(m.id, tier))}
                    className={`py-1.5 px-2 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      enhancement.mode === m.id
                        ? 'bg-[#7755FF] text-white'
                        : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
            </div>

            {/* Upscale & Compare & Restoration */}
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <span className="text-[11px] text-[#A8ADBD]">Escala GPU</span>
                <div className="grid grid-cols-3 gap-1">
                  {([1, 1.5, 2] as const).map((f) => (
                    <button
                      key={f}
                      type="button"
                      onClick={() => patchVideo({ upscaleFactor: f })}
                      className={`py-1 rounded text-[11px] font-mono cursor-pointer ${
                        enhancement.upscaleFactor === f ? 'bg-[#7755FF] text-white' : 'bg-[#141821] text-[#A8ADBD]'
                      }`}
                    >
                      {f}x
                    </button>
                  ))}
                </div>
              </div>
              <div className="space-y-1.5 flex flex-col justify-end">
                <label className="inline-flex items-center gap-2 text-[11px] text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enhancement.restorationMode}
                    onChange={(e) => patchVideo({ restorationMode: e.target.checked })}
                    className="accent-[#7755FF]"
                  />
                  Restauração clássica
                </label>
                <label className="inline-flex items-center gap-2 text-[11px] text-white cursor-pointer">
                  <input
                    type="checkbox"
                    checked={enhancement.splitCompare}
                    onChange={(e) => onChangeEnhancement({ ...enhancement, splitCompare: e.target.checked })}
                    className="accent-[#25D995]"
                  />
                  Comparar Antes / Depois
                </label>
              </div>
            </div>

            {enhancement.splitCompare && (
              <div className="space-y-1 p-2.5 rounded-lg bg-[#141821] border border-[#25D995]/40">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#A8ADBD]">Divisor Original | Melhorado</span>
                  <span className="font-mono text-[#25D995]">{enhancement.splitPosition}%</span>
                </div>
                <input
                  type="range"
                  min={5}
                  max={95}
                  value={enhancement.splitPosition}
                  onChange={(e) => onChangeEnhancement({ ...enhancement, splitPosition: Number(e.target.value) })}
                  className="w-full accent-[#25D995]"
                />
              </div>
            )}

            {/* Fine-grained 0..100 Sliders */}
            <div className="space-y-2.5 pt-2 border-t border-[#282E3A]">
              {(
                [
                  ['sharpening', 'Nitidez & Detalhes (Unsharp/Lanczos)'],
                  ['animeLineBoost', 'Realce de Traços Anime (Sobel)'],
                  ['denoise', 'Redução de Ruído Bilateral'],
                  ['deband', 'Anti-Banding de Gradientes'],
                  ['contrast', 'Contraste'],
                  ['brightness', 'Brilho'],
                  ['saturation', 'Saturação'],
                  ['temperature', 'Temperatura de Cor'],
                  ['gamma', 'Gama'],
                  ['shadows', 'Sombras'],
                  ['highlights', 'Realces'],
                ] as const
              ).map(([key, label]) => (
                <div key={key} className="space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#A8ADBD]">{label}</span>
                    <span className="font-mono text-white tabular-nums">{enhancement[key]}</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={enhancement[key]}
                    onChange={(e) => patchVideo({ [key]: Number(e.target.value) })}
                    className="w-full accent-[#7755FF] h-1.5"
                  />
                </div>
              ))}
            </div>
          </>
        )}

        {tab === 'audio' && (
          <>
            {audioCorsRestricted && (
              <div className="p-2.5 rounded-lg bg-[#F5B942]/10 border border-[#F5B942]/40 text-[11px] text-[#F5B942] leading-snug">
                Esta CDN externa não envia cabeçalho CORS para Web Audio API. Para não silenciar o vídeo, o áudio nativo está preservado. O DSP completo ativa automaticamente em fontes CORS/locais/NASA/PeerTube.
              </div>
            )}

            <div className="space-y-1.5">
              <span className="text-[11px] font-semibold text-white">Perfis Lumina Audio Engine (9 presets)</span>
              <div className="grid grid-cols-3 gap-1.5">
                {AUDIO_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => onChangeAudio(getAudioPreset(p.id))}
                    className={`py-1.5 px-2 rounded-lg text-[11px] font-medium cursor-pointer ${
                      audioDsp.preset === p.id
                        ? 'bg-[#7755FF] text-white'
                        : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-col gap-2 pt-1">
              <label className="inline-flex items-center gap-2 text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={audioDsp.normalize}
                  onChange={(e) => patchAudio({ normalize: e.target.checked })}
                  className="accent-[#7755FF]"
                />
                Normalização dinâmica de volume
              </label>
              <label className="inline-flex items-center gap-2 text-white cursor-pointer">
                <input
                  type="checkbox"
                  checked={audioDsp.dynamicRangeCompression}
                  onChange={(e) => patchAudio({ dynamicRangeCompression: e.target.checked })}
                  className="accent-[#7755FF]"
                />
                Modo Noturno (compressão de picos altos)
              </label>
            </div>

            <div className="space-y-2.5 pt-2 border-t border-[#282E3A]">
              <div className="space-y-0.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#A8ADBD]">Realce de Diálogo (2.8 kHz)</span>
                  <span className="font-mono text-white">{audioDsp.dialogueBoost}%</span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={audioDsp.dialogueBoost}
                  onChange={(e) => patchAudio({ dialogueBoost: Number(e.target.value) })}
                  className="w-full accent-[#7755FF]"
                />
              </div>

              {(
                [
                  ['bass', 'Graves (120 Hz)'],
                  ['mid', 'Médios (1.2 kHz)'],
                  ['treble', 'Agudos (8 kHz)'],
                ] as const
              ).map(([k, lbl]) => (
                <div key={k} className="space-y-0.5">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-[#A8ADBD]">{lbl}</span>
                    <span className="font-mono text-white">{audioDsp[k] > 0 ? `+${audioDsp[k]}` : audioDsp[k]} dB</span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={audioDsp[k]}
                    onChange={(e) => patchAudio({ [k]: Number(e.target.value) })}
                    className="w-full accent-[#7755FF]"
                  />
                </div>
              ))}

              <div className="space-y-0.5">
                <div className="flex justify-between text-[11px]">
                  <span className="text-[#A8ADBD]">Balanço Estéreo (E / D)</span>
                  <span className="font-mono text-white">{audioDsp.balance.toFixed(1)}</span>
                </div>
                <input
                  type="range"
                  min={-1}
                  max={1}
                  step={0.1}
                  value={audioDsp.balance}
                  onChange={(e) => patchAudio({ balance: Number(e.target.value) })}
                  className="w-full accent-[#7755FF]"
                />
              </div>
            </div>
          </>
        )}

        {tab === 'telemetry' && (
          <div className="space-y-3 font-mono text-[11px] tabular-nums">
            <div className="p-3 rounded-xl bg-[#141821] border border-[#282E3A] space-y-1">
              <div className="text-white font-semibold pb-1 border-b border-[#282E3A]">Telemetria em Tempo Real</div>
              <div className="flex justify-between text-[#A8ADBD]">
                <span>Resolução nativa</span>
                <span className="text-white">{telemetry.nativeWidth}×{telemetry.nativeHeight}</span>
              </div>
              <div className="flex justify-between text-[#A8ADBD]">
                <span>Resolução de saída</span>
                <span className="text-[#25D995]">{telemetry.outputWidth}×{telemetry.outputHeight}</span>
              </div>
              <div className="flex justify-between text-[#A8ADBD]">
                <span>FPS nativo / render</span>
                <span className="text-white">{telemetry.nativeFps} / {telemetry.renderFps} fps</span>
              </div>
              <div className="flex justify-between text-[#A8ADBD]">
                <span>Quadros descartados</span>
                <span className={telemetry.droppedFrames > 10 ? 'text-[#F5B942]' : 'text-white'}>
                  {telemetry.droppedFrames} / {telemetry.totalFrames}
                </span>
              </div>
              <div className="flex justify-between text-[#A8ADBD]">
                <span>Frame ms / orçamento</span>
                <span className="text-white">
                  {telemetry.frameProcessMs.toFixed(1)}ms / {telemetry.frameBudgetMs.toFixed(1)}ms
                </span>
              </div>
              <div className="flex justify-between text-[#A8ADBD]">
                <span>Buffer à frente</span>
                <span className="text-white">{telemetry.bufferAheadSec}s</span>
              </div>
              <div className="flex justify-between text-[#A8ADBD]">
                <span>Consumo estimado</span>
                <span className="text-white">
                  {telemetry.estimatedDataMbPerHour ? `${telemetry.estimatedDataMbPerHour} MB/h` : 'Calculando'}
                </span>
              </div>
            </div>

            {deviceProfile && (
              <div className="p-3 rounded-xl bg-[#141821] border border-[#282E3A] space-y-1">
                <div className="text-white font-semibold pb-1 border-b border-[#282E3A]">
                  Perfil do Dispositivo ({TIER_LABEL[deviceProfile.tier]})
                </div>
                <div className="text-[#A8ADBD]">
                  {deviceProfile.os} · {deviceProfile.browser} · {deviceProfile.logicalCores} núcleos
                  {deviceProfile.deviceMemoryGb ? ` · ${deviceProfile.deviceMemoryGb}GB RAM` : ''}
                </div>
                <div className="text-[#A8ADBD]">
                  Tela: {deviceProfile.screenWidth}×{deviceProfile.screenHeight} @{deviceProfile.estimatedRefreshHz}Hz (DPR {deviceProfile.pixelRatio})
                </div>
                <div className="text-[#A8ADBD] truncate" title={deviceProfile.gpuRenderer}>
                  GPU: {deviceProfile.gpuRenderer}
                </div>
                <div className="text-[#777F91]">
                  APIs: {[
                    deviceProfile.supportsWebGL2 && 'WebGL2',
                    deviceProfile.supportsWebGPU && 'WebGPU',
                    deviceProfile.supportsWebCodecs && 'WebCodecs',
                    deviceProfile.supportsMediaCapabilities && 'MediaCap',
                  ]
                    .filter(Boolean)
                    .join(' · ') || 'Fallback CPU'}
                  {' · '}Bench: {deviceProfile.benchmarkMs}ms
                </div>
                {deviceProfile.batteryLevel !== null && (
                  <div className="text-[#777F91]">
                    Bateria: {deviceProfile.batteryLevel}% {deviceProfile.batteryCharging ? '(Carregando)' : ''}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
