import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  DownloadCloud,
  ExternalLink,
  HardDrive,
  Loader2,
  Play,
  Power,
  RefreshCw,
  Server,
  Shield,
  Trash2,
} from 'lucide-react';
import type { AdminOverview, ProviderSummary, SourcesHealthResponse } from '../shared/types.ts';
import { luminaApi } from '../lib/api.ts';
import { l4Cache } from '../lib/indexedDbCache.ts';

const STATUS_META: Record<
  ProviderSummary['health']['status'],
  { label: string; colorClass: string }
> = {
  online: { label: 'Online', colorClass: 'text-[#25D995]' },
  degraded: { label: 'Degradado', colorClass: 'text-[#F5B942]' },
  offline: { label: 'Indisponível', colorClass: 'text-[#F05252]' },
  needs_key: { label: 'Chave opcional', colorClass: 'text-[#A58AFF]' },
  disabled: { label: 'Desativado', colorClass: 'text-[#777F91]' },
};

export const ProvidersAdminView: React.FC = () => {
  const [tab, setTab] = useState<'providers' | 'admin'>('providers');
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [sourcesHealth, setSourcesHealth] = useState<SourcesHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const l4Stats = l4Cache.getStats();

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 4500);
  };

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [data, health] = await Promise.all([
        luminaApi.getAdminOverview(),
        luminaApi.getSourcesHealth().catch(() => null),
      ]);
      setOverview(data);
      if (health) setSourcesHealth(health);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar painel de provedores.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const handleIncrementalSync = async (providerId?: string) => {
    setBusyId(`sync:${providerId || 'all'}`);
    try {
      const res = await luminaApi.triggerIncrementalSync(providerId, 1);
      setOverview(res.overview);
      void l4Cache.clear();
      showToast(
        `Sincronização incremental concluída: +${res.report.inserted} novos, ${res.report.updated} atualizados (total: ${res.report.afterTotal} obras únicas).`,
      );
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Falha na sincronização incremental.');
    } finally {
      setBusyId(null);
    }
  };

  const handleTestProvider = async (id: string) => {
    setBusyId(`test:${id}`);
    try {
      const res = await luminaApi.testProvider(id);
      showToast(
        `${res.provider.manifest.name}: ${STATUS_META[res.provider.health.status].label} (${res.provider.health.avgResponseMs}ms)`,
      );
      await loadOverview();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Falha ao testar provedor.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleProvider = async (p: ProviderSummary) => {
    setBusyId(`toggle:${p.manifest.id}`);
    try {
      await luminaApi.updateProvider(p.manifest.id, { enabled: !p.manifest.enabled });
      showToast(`${p.manifest.name} ${!p.manifest.enabled ? 'ativado' : 'desativado'}.`);
      await loadOverview();
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : 'Erro ao atualizar provedor.');
    } finally {
      setBusyId(null);
    }
  };

  const handleChangePriority = async (p: ProviderSummary, priority: number) => {
    setBusyId(`prio:${p.manifest.id}`);
    try {
      await luminaApi.updateProvider(p.manifest.id, { priority });
      await loadOverview();
    } catch {
      showToast('Não foi possível alterar a prioridade.');
    } finally {
      setBusyId(null);
    }
  };

  const handleClearCache = async (id: string, name: string) => {
    setBusyId(`cache:${id}`);
    try {
      const res = await luminaApi.clearProviderCache(id);
      await l4Cache.clear();
      showToast(`Cache de ${name} limpo (${res.removed} entradas L1 + cache local L4).`);
      await loadOverview();
    } catch {
      showToast('Falha ao limpar cache.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunJob = async (jobId: string, name: string) => {
    setBusyId(`job:${jobId}`);
    try {
      const res = await luminaApi.runAdminJob(jobId);
      setOverview(res.overview);
      showToast(`Tarefa "${name}" executada.`);
    } catch {
      showToast(`Erro ao executar "${name}".`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
            Central de Provedores & Administração
          </h1>
          <p className="text-sm text-[#A8ADBD] mt-1">
            Sincronização paginada incremental, cursores retomáveis, latência P50/P95/P99 e monitoramento em tempo real.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 bg-[#141821] border border-[#282E3A] p-1 rounded-xl">
            <button
              type="button"
              onClick={() => setTab('providers')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                tab === 'providers' ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
              }`}
            >
              <Server className="w-3.5 h-3.5" />
              Central de Fontes
            </button>
            <button
              type="button"
              onClick={() => setTab('admin')}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-semibold whitespace-nowrap cursor-pointer ${
                tab === 'admin' ? 'bg-[#7755FF] text-white' : 'text-[#A8ADBD] hover:text-white'
              }`}
            >
              <Activity className="w-3.5 h-3.5" />
              Painel Admin
            </button>
          </div>

          <button
            type="button"
            disabled={busyId === 'sync:all'}
            onClick={() => void handleIncrementalSync(undefined)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#7755FF] hover:bg-[#6644EE] text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
          >
            {busyId === 'sync:all' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <DownloadCloud className="w-3.5 h-3.5" />}
            Sincronizar próxima página
          </button>

          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-white cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Atualizar
          </button>

          <a
            href="/api/v1/docs"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-[#141821] border border-[#282E3A] hover:border-[#A58AFF] text-xs font-medium text-[#A58AFF]"
          >
            OpenAPI
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>
      </div>

      {toast && (
        <div className="p-3.5 rounded-xl bg-[#141821] border border-[#7755FF]/60 text-xs text-white flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-[#25D995] shrink-0" />
          <span>{toast}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-[#F05252]/10 border border-[#F05252]/40 text-sm text-[#F05252] flex items-center gap-2">
          <AlertCircle className="w-5 h-5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {loading && !overview ? (
        <div className="py-16 flex items-center gap-3 text-sm text-[#A8ADBD]">
          <Loader2 className="w-5 h-5 animate-spin text-[#7755FF]" />
          Consultando Provider Engine...
        </div>
      ) : overview && tab === 'providers' ? (
        <div className="space-y-5">
          {sourcesHealth && (
            <section className="p-4 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="font-display text-sm font-bold text-white">
                    Saúde das Fontes (/api/health/sources)
                  </h2>
                  <p className="text-xs text-[#777F91]">
                    Fontes gratuitas ativas por padrão; APIs opcionais permanecem em standby até a variável de ambiente ser definida no servidor.
                  </p>
                </div>
                <div className="flex items-center gap-3 text-xs tabular-nums">
                  <span className="px-2.5 py-1 rounded-lg bg-[#25D995]/15 border border-[#25D995]/40 text-[#25D995] font-semibold">
                    {sourcesHealth.summary.active} ativas
                  </span>
                  <span className="px-2.5 py-1 rounded-lg bg-[#7755FF]/15 border border-[#7755FF]/40 text-[#A58AFF] font-semibold">
                    {sourcesHealth.summary.standby} standby
                  </span>
                  {sourcesHealth.summary.error > 0 && (
                    <span className="px-2.5 py-1 rounded-lg bg-[#F05252]/15 border border-[#F05252]/40 text-[#F05252] font-semibold">
                      {sourcesHealth.summary.error} com erro
                    </span>
                  )}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                {sourcesHealth.sources.map((src) => (
                  <div
                    key={src.id}
                    className="px-2.5 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-[11px] flex items-center gap-1.5"
                    title={src.keyEnvVar ? `Variável opcional: ${src.keyEnvVar} · Cache TTL: ${src.cacheTtlSeconds}s` : `Cache TTL: ${src.cacheTtlSeconds}s`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        src.status === 'active'
                          ? 'bg-[#25D995]'
                          : src.status === 'standby'
                            ? 'bg-[#A58AFF]'
                            : src.status === 'degraded'
                              ? 'bg-[#F5B942]'
                              : 'bg-[#F05252]'
                      }`}
                    />
                    <span className="text-white font-medium">{src.name}</span>
                    {src.status === 'standby' && src.keyEnvVar && (
                      <span className="font-mono text-[10px] text-[#777F91]">({src.keyEnvVar})</span>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {overview.providers.map((p) => {
            const st = STATUS_META[p.health.status];
            const syncSt = overview.syncStates?.find((s) => s.providerId === p.manifest.id);
            return (
              <div
                key={p.manifest.id}
                className="p-5 rounded-2xl bg-[#0D1017] border border-[#282E3A] flex flex-col justify-between gap-4"
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <h2 className="font-display text-base font-bold text-white truncate">
                          {p.manifest.name}
                        </h2>
                        <span className={`text-xs font-semibold ${st.colorClass}`}>
                          {st.label}
                        </span>
                      </div>
                      <p className="text-xs text-[#A8ADBD] mt-1 leading-relaxed">
                        {p.manifest.description}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busyId === `toggle:${p.manifest.id}`}
                      onClick={() => void handleToggleProvider(p)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-medium shrink-0 cursor-pointer ${
                        p.manifest.enabled
                          ? 'bg-[#25D995]/10 border-[#25D995]/40 text-[#25D995]'
                          : 'bg-[#141821] border-[#282E3A] text-[#777F91]'
                      }`}
                    >
                      <Power className="w-3.5 h-3.5" />
                      {p.manifest.enabled ? 'Ativo' : 'Pausado'}
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-[#A8ADBD] tabular-nums">
                    <span>v{p.manifest.version}</span>
                    <span>·</span>
                    <span>{p.manifest.supportsDirectPlay ? 'Reprodução direta' : 'Somente metadados'}</span>
                    <span>·</span>
                    <span>Cursor: página {syncSt?.page ?? 1}</span>
                    <span>·</span>
                    <span>{p.manifest.hasAds ? 'Pode ter anúncios' : 'Sem anúncios'}</span>
                  </div>

                  <div className="grid grid-cols-4 gap-2 pt-1">
                    <div className="p-2.5 rounded-xl bg-[#141821] border border-[#282E3A]/70">
                      <span className="text-[10px] text-[#777F91] block">Catálogo único</span>
                      <span className="font-mono text-sm font-bold text-white tabular-nums">
                        {p.health.catalogCount}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#141821] border border-[#282E3A]/70">
                      <span className="text-[10px] text-[#777F91] block">Reproduzíveis</span>
                      <span className="font-mono text-sm font-bold text-[#25D995] tabular-nums">
                        {p.health.validSourceCount}
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#141821] border border-[#282E3A]/70">
                      <span className="text-[10px] text-[#777F91] block">Latência</span>
                      <span className="font-mono text-sm font-bold text-white tabular-nums">
                        {p.health.avgResponseMs}ms
                      </span>
                    </div>
                    <div className="p-2.5 rounded-xl bg-[#141821] border border-[#282E3A]/70">
                      <span className="text-[10px] text-[#777F91] block">Erros</span>
                      <span className="font-mono text-sm font-bold text-white tabular-nums">
                        {Math.round(p.health.errorRate * 100)}%
                      </span>
                    </div>
                  </div>

                  <div className="text-[11px] text-[#777F91] space-y-0.5">
                    <div>
                      <strong className="text-[#A8ADBD]">Licença:</strong> {p.manifest.license}
                    </div>
                    <div>
                      <strong className="text-[#A8ADBD]">Autenticação:</strong>{' '}
                      {p.manifest.requiresKey
                        ? p.manifest.keyConfigured
                          ? 'Chave configurada no servidor'
                          : 'Opcional — configure no .env do servidor'
                        : 'Acesso aberto sem chave'}
                    </div>
                    {(p.health.lastError || syncSt?.lastError) && (
                      <div className="text-[#F05252]">Último erro: {syncSt?.lastError || p.health.lastError}</div>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-[#282E3A]">
                  <label className="inline-flex items-center gap-2 text-xs text-[#A8ADBD]">
                    <span>Prioridade:</span>
                    <input
                      type="number"
                      min={1}
                      max={100}
                      defaultValue={p.manifest.priority}
                      onBlur={(e) => {
                        const val = Number(e.target.value);
                        if (Number.isFinite(val) && val >= 1 && val <= 100 && val !== p.manifest.priority) {
                          void handleChangePriority(p, val);
                        }
                      }}
                      className="w-16 px-2 py-1 rounded-md bg-[#141821] border border-[#282E3A] text-white font-mono text-xs tabular-nums"
                    />
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    {p.manifest.id !== 'omdb' && (
                      <button
                        type="button"
                        disabled={busyId === `sync:${p.manifest.id}`}
                        onClick={() => void handleIncrementalSync(p.manifest.id)}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#7755FF]/60 hover:bg-[#7755FF] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                      >
                        {busyId === `sync:${p.manifest.id}` ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <DownloadCloud className="w-3.5 h-3.5" />
                        )}
                        +1 pág.
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busyId === `test:${p.manifest.id}`}
                      onClick={() => void handleTestProvider(p.manifest.id)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                    >
                      {busyId === `test:${p.manifest.id}` ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Activity className="w-3.5 h-3.5" />
                      )}
                      Testar
                    </button>
                    <button
                      type="button"
                      disabled={busyId === `cache:${p.manifest.id}`}
                      onClick={() => void handleClearCache(p.manifest.id, p.manifest.name)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#A58AFF] text-[#A8ADBD] hover:text-white text-xs cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Cache
                    </button>
                    <a
                      href={p.manifest.docsUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white text-xs inline-flex items-center gap-1"
                    >
                      Docs
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>
              </div>
            );
          })}
          </div>
        </div>
      ) : overview ? (
        <div className="space-y-6">
          {/* Expanded Real Catalog KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-3">
            {[
              { label: 'Obras únicas', val: overview.totals.totalUnique, accent: 'text-white' },
              { label: 'Reproduzíveis', val: overview.totals.fullPlayableWorks, accent: 'text-[#25D995]' },
              { label: 'Episódios', val: overview.totals.episodes, accent: 'text-[#A58AFF]' },
              { label: 'Filmes', val: overview.totals.movies, accent: 'text-white' },
              { label: 'Séries', val: overview.totals.series, accent: 'text-white' },
              { label: 'Animes', val: overview.totals.animes, accent: 'text-white' },
              { label: 'Docs', val: overview.totals.documentaries, accent: 'text-white' },
              { label: 'Em breve', val: overview.totals.upcoming, accent: 'text-[#F5B942]' },
            ].map((kpi) => (
              <div key={kpi.label} className="p-4 rounded-xl bg-[#0D1017] border border-[#282E3A] space-y-1">
                <span className="text-[11px] text-[#777F91] block">{kpi.label}</span>
                <span className={`font-display text-2xl font-extrabold tabular-nums ${kpi.accent}`}>
                  {kpi.val}
                </span>
              </div>
            ))}
          </div>

          {/* Runtime Resources + Latency P50/P95/P99 + L1/L4 Cache */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="p-4 rounded-xl bg-[#0D1017] border border-[#282E3A] flex items-center gap-3">
              <Cpu className="w-5 h-5 text-[#A58AFF] shrink-0" />
              <div className="text-xs tabular-nums">
                <span className="text-[#777F91] block">Latência API (P50 / P95 / P99)</span>
                <span className="text-white font-mono font-semibold">
                  {overview.system.percentiles?.p50 ?? 0}ms / {overview.system.percentiles?.p95 ?? 0}ms / {overview.system.percentiles?.p99 ?? 0}ms
                </span>
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[#0D1017] border border-[#282E3A] flex items-center gap-3">
              <Database className="w-5 h-5 text-[#25D995] shrink-0" />
              <div className="text-xs tabular-nums">
                <span className="text-[#777F91] block">Cache L1 Servidor / L4 Navegador</span>
                <span className="text-white font-mono font-semibold">
                  L1: {overview.totals.cacheEntries} ({overview.totals.cacheHitRate}% hit) · L4: {l4Stats.hitRate}% hit
                </span>
              </div>
            </div>
            <div className="p-4 rounded-xl bg-[#0D1017] border border-[#282E3A] flex items-center gap-3">
              <HardDrive className="w-5 h-5 text-[#F5B942] shrink-0" />
              <div className="text-xs tabular-nums">
                <span className="text-[#777F91] block">Memória & Runtime</span>
                <span className="text-white font-mono font-semibold">
                  {overview.system.memoryRssMb} MB RSS · {Math.floor(overview.system.uptimeSeconds / 60)}m uptime · {overview.system.nodeVersion}
                </span>
              </div>
            </div>
          </div>

          {/* Scheduled Jobs */}
          <section className="p-5 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
                <Clock className="w-4 h-4 text-[#A58AFF]" />
                Tarefas Agendadas de Sincronização (Segundo Plano)
              </h2>
            </div>
            <div className="divide-y divide-[#282E3A]">
              {overview.scheduledJobs.map((job) => (
                <div key={job.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-medium text-white">{job.name}</p>
                    <p className="text-xs text-[#777F91] tabular-nums">
                      Periodicidade: a cada {job.intervalHours}h · Status: {job.status}
                      {job.lastRunAt ? ` · Última execução: ${new Date(job.lastRunAt).toLocaleTimeString('pt-BR')}` : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={busyId === `job:${job.id}`}
                    onClick={() => void handleRunJob(job.id, job.name)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-white cursor-pointer disabled:opacity-50"
                  >
                    {busyId === `job:${job.id}` ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Play className="w-3.5 h-3.5" />
                    )}
                    Executar agora
                  </button>
                </div>
              ))}
            </div>
          </section>

          {/* Recent Logs */}
          <section className="p-5 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-3">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Shield className="w-4 h-4 text-[#25D995]" />
              Registros Recentes dos Provedores
            </h2>
            {overview.recentLogs.length === 0 ? (
              <p className="text-xs text-[#777F91]">Nenhum evento registrado ainda.</p>
            ) : (
              <div className="space-y-1.5 max-h-64 overflow-y-auto lumina-scroll font-mono text-[11px]">
                {overview.recentLogs.slice(0, 30).map((log, i) => (
                  <div key={`${log.timestamp}-${i}`} className="flex items-start gap-2 text-[#A8ADBD]">
                    <span className="text-[#777F91] shrink-0 tabular-nums">
                      {new Date(log.timestamp).toLocaleTimeString('pt-BR')}
                    </span>
                    <span
                      className={`shrink-0 uppercase ${
                        log.level === 'error'
                          ? 'text-[#F05252]'
                          : log.level === 'warn'
                            ? 'text-[#F5B942]'
                            : 'text-[#25D995]'
                      }`}
                    >
                      [{log.providerId}]
                    </span>
                    <span className="break-words">{log.message}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      ) : null}
    </div>
  );
};
