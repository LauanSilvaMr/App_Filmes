import React, { useState } from 'react';
import { CheckCircle2, Loader2, Play, RefreshCw, ShieldCheck, SlidersHorizontal, X, AlertCircle } from 'lucide-react';
import type { ResolvedSource, SourceRankingWeights } from '../shared/types.ts';
import { luminaApi } from '../lib/api.ts';

interface SourceSelectorModalProps {
  title: string;
  sources: ResolvedSource[];
  weights: SourceRankingWeights;
  onUpdateWeights: (w: SourceRankingWeights) => void;
  onRefresh: () => void;
  onSelectSource: (source: ResolvedSource) => void;
  onClose: () => void;
}

const INDICATOR_LABELS: Record<ResolvedSource['indicators'][number], string> = {
  recommended: 'Recomendado',
  best_quality: 'Melhor qualidade',
  most_stable: 'Mais estável',
  low_bandwidth: 'Menor consumo',
  direct_play: 'Reprodução direta',
  personal_library: 'Biblioteca pessoal',
};

function formatBytes(bytes?: number): string {
  if (!bytes || bytes <= 0) return 'Stream adaptativo';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${Math.round(mb)} MB`;
}

export const SourceSelectorModal: React.FC<SourceSelectorModalProps> = ({
  title,
  sources,
  weights,
  onUpdateWeights,
  onRefresh,
  onSelectSource,
  onClose,
}) => {
  const [showWeights, setShowWeights] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, { ok: boolean; latencyMs: number; status: number }>>({});

  const handleTest = async (src: ResolvedSource) => {
    const url = src.variants[0]?.url;
    if (!url) return;
    setTestingId(src.id);
    try {
      const res = await luminaApi.validateStream(url);
      setTestResults((prev) => ({ ...prev, [src.id]: { ok: res.ok, latencyMs: res.latencyMs, status: res.status } }));
    } catch {
      setTestResults((prev) => ({ ...prev, [src.id]: { ok: false, latencyMs: 0, status: 0 } }));
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
      <div className="w-full max-w-3xl max-h-[88vh] flex flex-col bg-[#0D1017] border border-[#282E3A] rounded-2xl overflow-hidden shadow-2xl">
        <div className="flex items-center justify-between gap-4 px-6 py-4 border-b border-[#282E3A]">
          <div className="min-w-0">
            <h2 className="font-display text-lg font-bold text-white truncate">Selecionar fonte verificada</h2>
            <p className="text-xs text-[#A8ADBD] truncate mt-0.5">{title}</p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setShowWeights((s) => !s)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer ${
                showWeights
                  ? 'bg-[#7755FF]/15 border-[#7755FF] text-[#A58AFF]'
                  : 'bg-[#141821] border-[#282E3A] text-[#A8ADBD] hover:text-white'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              Pesos
            </button>
            <button
              type="button"
              onClick={onRefresh}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-xs font-medium text-[#A8ADBD] hover:text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Atualizar
            </button>
            <button
              type="button"
              aria-label="Fechar seletor de fontes"
              onClick={onClose}
              className="w-8 h-8 rounded-lg bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto lumina-scroll p-6 space-y-5">
          {showWeights && (
            <div className="p-4 rounded-xl bg-[#141821] border border-[#282E3A] space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold text-white">Personalizar classificação inteligente (0–100)</p>
                <button
                  type="button"
                  onClick={onRefresh}
                  className="text-xs text-[#A58AFF] hover:underline cursor-pointer"
                >
                  Reaplicar pontuação
                </button>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                {(
                  [
                    ['stability', 'Estabilidade'],
                    ['quality', 'Qualidade vídeo'],
                    ['language', 'Idioma preferido'],
                    ['speed', 'Velocidade'],
                    ['subtitles', 'Legendas'],
                    ['compatibility', 'Direct Play'],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="space-y-1">
                    <div className="flex justify-between text-[11px] text-[#A8ADBD] tabular-nums">
                      <span>{label}</span>
                      <span className="text-white font-mono">{weights[key]}%</span>
                    </div>
                    <input
                      type="range"
                      min={0}
                      max={50}
                      value={weights[key]}
                      onChange={(e) => onUpdateWeights({ ...weights, [key]: Number(e.target.value) })}
                      className="w-full accent-[#7755FF]"
                    />
                  </label>
                ))}
              </div>
            </div>
          )}

          {sources.length === 0 ? (
            <div className="py-12 text-center space-y-2">
              <AlertCircle className="w-8 h-8 text-[#F5B942] mx-auto" />
              <p className="font-display text-base font-semibold text-white">Nenhuma fonte reproduzível encontrada</p>
              <p className="text-sm text-[#A8ADBD] max-w-md mx-auto">
                O LUMINA PLAY exibe apenas streams com licença verificada ou da sua biblioteca pessoal conectada.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              {sources.map((src) => {
                const testRes = testResults[src.id];
                return (
                  <div
                    key={src.id}
                    className="p-4 rounded-xl bg-[#141821] border border-[#282E3A] hover:border-[#7755FF]/70 transition-colors space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-display text-sm font-bold text-white">{src.providerName}</span>
                          <span className="text-xs text-[#777F91]">·</span>
                          <span className="text-xs text-[#A8ADBD]">{src.editionName}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#A8ADBD] tabular-nums">
                          <span className="text-white font-medium">{src.bestResolution}p</span>
                          <span>·</span>
                          <span className="uppercase">{src.format}</span>
                          <span>·</span>
                          <span>{src.codec}</span>
                          <span>·</span>
                          <span>{src.dubbed ? 'Dublado PT' : `Áudio ${src.language.toUpperCase()}`}</span>
                          <span>·</span>
                          <span>{src.subtitles.length > 0 ? `${src.subtitles.length} legenda(s)` : 'Sem legenda externa'}</span>
                          <span>·</span>
                          <span>{formatBytes(src.sizeBytes)}</span>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#777F91]">
                          <span className="text-[#25D995] inline-flex items-center gap-1">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            {src.license.name}
                          </span>
                          <span>·</span>
                          <span>{src.hasAds ? 'Pode conter anúncios' : 'Sem publicidade'}</span>
                          <span>·</span>
                          <span>{src.allowsDownload ? 'Download autorizado' : 'Somente streaming'}</span>
                          {src.indicators.length > 0 && (
                            <>
                              <span>·</span>
                              <span className="text-[#A58AFF]">
                                {src.indicators.map((ind) => INDICATOR_LABELS[ind]).join(' / ')}
                              </span>
                            </>
                          )}
                        </div>
                      </div>

                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right tabular-nums">
                          <div className="font-mono text-lg font-bold text-[#25D995]">{src.score.total}</div>
                          <div className="text-[10px] text-[#777F91]">Pontuação</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onSelectSource(src)}
                          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          Reproduzir
                        </button>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#282E3A]/70 text-[11px] text-[#777F91] tabular-nums">
                      <span>
                        Estabilidade {src.stabilityScore}% · Resposta ~{src.estimatedSpeedMs}ms · {src.variants.length} variante(s)
                      </span>
                      <div className="flex items-center gap-3">
                        {testRes && (
                          <span className={testRes.ok ? 'text-[#25D995] inline-flex items-center gap-1' : 'text-[#F05252]'}>
                            {testRes.ok ? (
                              <>
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                Validado ({testRes.latencyMs}ms)
                              </>
                            ) : (
                              `Indisponível (HTTP ${testRes.status})`
                            )}
                          </span>
                        )}
                        <button
                          type="button"
                          disabled={testingId === src.id}
                          onClick={() => void handleTest(src)}
                          className="text-[#A58AFF] hover:text-white inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                        >
                          {testingId === src.id && <Loader2 className="w-3 h-3 animate-spin" />}
                          Testar fonte
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
