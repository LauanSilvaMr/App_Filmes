import React, { useState } from 'react';
import {
  CheckCircle2,
  FileVideo,
  FolderOpen,
  HardDrive,
  Link2,
  ListVideo,
  Loader2,
  Play,
  Plus,
  Server,
  Trash2,
  AlertCircle,
} from 'lucide-react';
import type { MediaDetails, MediaItem, ResolvedSource } from '../shared/types.ts';
import { useLumina } from '../context/LuminaContext.tsx';
import { luminaApi } from '../lib/api.ts';
import { MediaImage } from './MediaImage.tsx';

interface PersonalLibraryViewProps {
  onStartPlayback: (details: MediaDetails, source: ResolvedSource) => void;
}

interface M3uEntry {
  id: string;
  title: string;
  group: string;
  logo?: string;
  url: string;
  format: 'hls' | 'mp4' | 'webm';
}

function makeDirectDetailsAndSource(opts: {
  id: string;
  title: string;
  url: string;
  format: 'hls' | 'mp4' | 'webm';
  providerName: string;
  posterUrl?: string;
  synopsis?: string;
}): { details: MediaDetails; source: ResolvedSource } {
  const source: ResolvedSource = {
    id: `src_${opts.id}`,
    providerId: 'personal_library',
    providerName: opts.providerName,
    editionName: 'Reprodução direta pessoal',
    playbackType: opts.format === 'hls' ? 'hls' : 'personal',
    variants: [
      {
        url: opts.url,
        resolution: 1080,
        label: opts.format === 'hls' ? 'HLS Adaptativo' : 'Direct Play Original',
        format: opts.format,
      },
    ],
    bestResolution: 1080,
    format: opts.format,
    codec: opts.format === 'webm' ? 'VP9' : 'H.264',
    language: 'Original',
    dubbed: false,
    subtitled: false,
    subtitles: [],
    audioTracks: [],
    estimatedSpeedMs: 50,
    stabilityScore: 95,
    allowsDownload: false,
    hasAds: false,
    origin: 'personal_library',
    license: {
      name: 'Biblioteca Pessoal / Autorizada pelo Usuário',
      allowsDirectPlay: true,
      allowsDownload: false,
      hasAds: false,
      verified: true,
    },
    indicators: ['personal_library', 'direct_play'],
    score: {
      total: 98,
      stability: 95,
      quality: 96,
      language: 100,
      speed: 98,
      subtitles: 80,
      compatibility: 95,
    },
    validatedAt: new Date().toISOString(),
  };

  const details: MediaDetails = {
    id: opts.id,
    providerId: 'personal_library',
    providerName: opts.providerName,
    mediaType: 'movie',
    title: opts.title,
    synopsis: opts.synopsis || 'Mídia reproduzida diretamente da sua biblioteca pessoal ou arquivo local.',
    genres: ['Biblioteca Pessoal'],
    languages: ['Original'],
    posterUrl: opts.posterUrl,
    hasAds: false,
    isFree: true,
    isPlayable: true,
    availability: 'personal_library',
    externalIds: {},
    provenance: [opts.providerName],
    cast: [],
    trailers: [],
    sources: [source],
    similar: [],
  };

  return { details, source };
}

export const PersonalLibraryView: React.FC<PersonalLibraryViewProps> = ({ onStartPlayback }) => {
  const { personalLibraries, addPersonalLibrary, removePersonalLibrary } = useLumina();
  const [activeTab, setActiveTab] = useState<'jellyfin' | 'm3u' | 'direct' | 'local'>('jellyfin');

  // Jellyfin form
  const [jfName, setJfName] = useState('Meu Servidor Jellyfin');
  const [jfUrl, setJfUrl] = useState('');
  const [jfApiKey, setJfApiKey] = useState('');
  const [jfUserId, setJfUserId] = useState('');
  const [jfTesting, setJfTesting] = useState(false);
  const [jfStatus, setJfStatus] = useState<{ ok: boolean; msg: string; libraries?: { id: string; name: string }[] } | null>(null);
  const [jfItems, setJfItems] = useState<MediaItem[]>([]);
  const [jfSourcesMap, setJfSourcesMap] = useState<Record<string, ResolvedSource[]>>({});
  const [jfLoadingItems, setJfLoadingItems] = useState(false);

  // M3U state
  const [m3uText, setM3uText] = useState('');
  const [m3uEntries, setM3uEntries] = useState<M3uEntry[]>([]);
  const [m3uLoading, setM3uLoading] = useState(false);
  const [m3uError, setM3uError] = useState<string | null>(null);

  // Direct URL state
  const [directTitle, setDirectTitle] = useState('');
  const [directUrl, setDirectUrl] = useState('');
  const [directError, setDirectError] = useState<string | null>(null);

  // Local files state
  const [localFiles, setLocalFiles] = useState<{ id: string; name: string; sizeMb: string; url: string; format: 'mp4' | 'webm' }[]>([]);

  const handleTestJellyfin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!jfUrl.trim()) return;
    setJfTesting(true);
    setJfStatus(null);
    try {
      const res = await luminaApi.testJellyfin(jfUrl.trim(), jfApiKey.trim() || undefined, jfUserId.trim() || undefined);
      if (res.ok) {
        setJfStatus({
          ok: true,
          msg: `Conectado a ${res.serverName || 'Jellyfin'} (v${res.version || '?'})`,
          libraries: res.libraries,
        });
      } else {
        setJfStatus({ ok: false, msg: res.error || 'Falha na conexão com o servidor Jellyfin.' });
      }
    } catch (err: unknown) {
      setJfStatus({ ok: false, msg: err instanceof Error ? err.message : 'Erro ao testar Jellyfin.' });
    } finally {
      setJfTesting(false);
    }
  };

  const handleSaveJellyfin = async () => {
    if (!jfUrl.trim()) return;
    await addPersonalLibrary({
      name: jfName.trim() || 'Servidor Jellyfin',
      connectorType: 'jellyfin',
      serverUrl: jfUrl.trim(),
      libraryName: jfStatus?.libraries?.[0]?.name,
      enabled: true,
    });
  };

  const handleLoadJellyfinItems = async (parentId?: string) => {
    if (!jfUrl.trim() || !jfApiKey.trim() || !jfUserId.trim()) {
      setJfStatus({ ok: false, msg: 'Informe URL, API Key e User ID do Jellyfin para listar o acervo.' });
      return;
    }
    setJfLoadingItems(true);
    try {
      const res = await luminaApi.getJellyfinItems(jfUrl.trim(), jfApiKey.trim(), jfUserId.trim(), parentId);
      setJfItems(res.items);
      setJfSourcesMap(res.sourcesByMediaId);
    } catch (err: unknown) {
      setJfStatus({ ok: false, msg: err instanceof Error ? err.message : 'Erro ao listar itens do Jellyfin.' });
    } finally {
      setJfLoadingItems(false);
    }
  };

  const handleParseM3u = async (contentOverride?: string) => {
    const payload = contentOverride ?? m3uText;
    if (!payload.trim()) return;
    setM3uLoading(true);
    setM3uError(null);
    try {
      const res = await luminaApi.parseM3u(payload);
      setM3uEntries(res.entries);
      if (res.entries.length === 0) {
        setM3uError('Nenhuma URL HTTP/HTTPS válida foi encontrada nesta lista M3U.');
      }
    } catch (err: unknown) {
      setM3uError(err instanceof Error ? err.message : 'Falha ao processar a lista M3U.');
    } finally {
      setM3uLoading(false);
    }
  };

  const handleUploadM3uFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setM3uText(text);
    void handleParseM3u(text);
  };

  const handlePlayDirectUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setDirectError(null);
    const trimmed = directUrl.trim();
    if (!/^https?:\/\//i.test(trimmed)) {
      setDirectError('Informe uma URL HTTP ou HTTPS válida para um stream autorizado (.m3u8, .mp4 ou .webm).');
      return;
    }
    const lower = trimmed.toLowerCase();
    const format: 'hls' | 'mp4' | 'webm' = lower.includes('.m3u8') ? 'hls' : lower.includes('.webm') ? 'webm' : 'mp4';
    const { details, source } = makeDirectDetailsAndSource({
      id: `direct_${Date.now()}`,
      title: directTitle.trim() || 'Stream Direto Autorizado',
      url: trimmed,
      format,
      providerName: 'URL Direta Pessoal',
    });
    onStartPlayback(details, source);
  };

  const handlePickLocalVideos = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    const mapped = files.map((file, idx) => {
      const blobUrl = URL.createObjectURL(file);
      const lower = file.name.toLowerCase();
      return {
        id: `local_${Date.now()}_${idx}`,
        name: file.name,
        sizeMb: (file.size / (1024 * 1024)).toFixed(1),
        url: blobUrl,
        format: (lower.endsWith('.webm') ? 'webm' : 'mp4') as 'mp4' | 'webm',
      };
    });
    setLocalFiles((prev) => [...mapped, ...prev]);
  };

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-8">
      <div>
        <h1 className="font-display text-2xl sm:text-3xl font-bold text-white tracking-tight">
          Bibliotecas Pessoais & Fontes Privadas
        </h1>
        <p className="text-sm text-[#A8ADBD] mt-1">
          Conecte seu servidor Jellyfin, importe listas M3U/M3U8 autorizadas ou reproduza arquivos locais diretamente no player sem upload.
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#282E3A] pb-3">
        {(
          [
            ['jellyfin', 'Servidor Jellyfin', Server],
            ['m3u', 'Lista M3U / M3U8', ListVideo],
            ['direct', 'URL Direta Autorizada', Link2],
            ['local', 'Arquivos Locais', HardDrive],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setActiveTab(id)}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
              activeTab === id
                ? 'bg-[#7755FF] text-white'
                : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      {/* Saved Personal Libraries Summary */}
      {personalLibraries.length > 0 && (
        <div className="space-y-3">
          <h2 className="font-display text-sm font-semibold text-white">Conectores salvos na sua conta</h2>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {personalLibraries.map((lib) => (
              <div
                key={lib.id}
                className="p-4 rounded-xl bg-[#141821] border border-[#282E3A] flex items-center justify-between gap-3"
              >
                <div className="min-w-0">
                  <p className="font-display text-sm font-semibold text-white truncate">{lib.name}</p>
                  <p className="text-xs text-[#777F91] truncate font-mono">{lib.serverUrl}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {lib.connectorType === 'jellyfin' && (
                    <button
                      type="button"
                      onClick={() => {
                        setActiveTab('jellyfin');
                        setJfName(lib.name);
                        setJfUrl(lib.serverUrl);
                      }}
                      className="px-2.5 py-1.5 rounded-lg bg-[#1B202B] hover:bg-[#7755FF] text-xs text-white cursor-pointer"
                    >
                      Usar
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`Remover ${lib.name}`}
                    onClick={() => void removePersonalLibrary(lib.id)}
                    className="p-1.5 rounded-lg text-[#777F91] hover:text-[#F05252] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* JELLYFIN TAB */}
      {activeTab === 'jellyfin' && (
        <div className="space-y-6">
          <form onSubmit={(e) => void handleTestJellyfin(e)} className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <label className="space-y-1.5 text-xs">
                <span className="text-[#A8ADBD] font-medium">Apelido da biblioteca</span>
                <input
                  type="text"
                  value={jfName}
                  onChange={(e) => setJfName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
                />
              </label>
              <label className="space-y-1.5 text-xs">
                <span className="text-[#A8ADBD] font-medium">URL pública do servidor Jellyfin (HTTPS)</span>
                <input
                  type="url"
                  required
                  placeholder="https://meu-jellyfin.exemplo.com"
                  value={jfUrl}
                  onChange={(e) => setJfUrl(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm font-mono"
                />
              </label>
              <label className="space-y-1.5 text-xs">
                <span className="text-[#A8ADBD] font-medium">API Key (não é salva na nuvem, usada apenas na sessão)</span>
                <input
                  type="password"
                  placeholder="Chave de API gerada no painel Jellyfin"
                  value={jfApiKey}
                  onChange={(e) => setJfApiKey(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm font-mono"
                />
              </label>
              <label className="space-y-1.5 text-xs">
                <span className="text-[#A8ADBD] font-medium">User ID do Jellyfin</span>
                <input
                  type="text"
                  placeholder="ID do usuário Jellyfin"
                  value={jfUserId}
                  onChange={(e) => setJfUserId(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm font-mono"
                />
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                type="submit"
                disabled={jfTesting}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                {jfTesting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Server className="w-4 h-4" />}
                Testar conexão
              </button>
              <button
                type="button"
                disabled={jfLoadingItems || !jfUrl || !jfApiKey || !jfUserId}
                onClick={() => void handleLoadJellyfinItems()}
                className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
              >
                {jfLoadingItems ? <Loader2 className="w-4 h-4 animate-spin" /> : <FolderOpen className="w-4 h-4" />}
                Carregar itens do acervo
              </button>
              <button
                type="button"
                disabled={!jfUrl.trim()}
                onClick={() => void handleSaveJellyfin()}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#1B202B] hover:bg-[#282E3A] text-[#A8ADBD] hover:text-white text-xs font-medium cursor-pointer disabled:opacity-40"
              >
                <Plus className="w-4 h-4" />
                Salvar URL do servidor
              </button>
            </div>

            {jfStatus && (
              <div
                className={`p-3.5 rounded-xl border text-xs flex items-center gap-2 ${
                  jfStatus.ok
                    ? 'bg-[#25D995]/10 border-[#25D995]/40 text-[#25D995]'
                    : 'bg-[#F05252]/10 border-[#F05252]/40 text-[#F05252]'
                }`}
              >
                {jfStatus.ok ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
                <span>{jfStatus.msg}</span>
              </div>
            )}
          </form>

          {jfItems.length > 0 && (
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-5 gap-4">
              {jfItems.map((it) => {
                const srcs = jfSourcesMap[it.id] || [];
                return (
                  <div
                    key={it.id}
                    className="rounded-xl overflow-hidden bg-[#141821] border border-[#282E3A] flex flex-col"
                  >
                    <div className="aspect-[2/3] bg-[#07080C]">
                      <MediaImage src={it.posterUrl} alt={it.title} fallbackTitle={it.title} className="w-full h-full" />
                    </div>
                    <div className="p-3 space-y-2 flex-1 flex flex-col justify-between">
                      <div>
                        <p className="font-display text-sm font-semibold text-white truncate">{it.title}</p>
                        <p className="text-[11px] text-[#777F91]">{it.year || 'Jellyfin'}</p>
                      </div>
                      {srcs[0] && (
                        <button
                          type="button"
                          onClick={() =>
                            onStartPlayback(
                              { ...it, cast: [], trailers: [], sources: srcs, similar: [] },
                              srcs[0],
                            )
                          }
                          className="w-full inline-flex items-center justify-center gap-1.5 py-2 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer"
                        >
                          <Play className="w-3.5 h-3.5 fill-current" />
                          Direct Play
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* M3U TAB */}
      {activeTab === 'm3u' && (
        <div className="space-y-5">
          <div className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-white">Importar playlist M3U / M3U8</h2>
                <p className="text-xs text-[#777F91]">
                  Cole o conteúdo de uma lista pessoal/autorizada ou carregue um arquivo .m3u / .m3u8.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-white cursor-pointer">
                <FolderOpen className="w-4 h-4 text-[#A58AFF]" />
                Carregar arquivo .M3U
                <input type="file" accept=".m3u,.m3u8,.txt" onChange={(e) => void handleUploadM3uFile(e)} className="hidden" />
              </label>
            </div>

            <textarea
              rows={6}
              value={m3uText}
              onChange={(e) => setM3uText(e.target.value)}
              placeholder={'#EXTM3U\n#EXTINF:-1 group-title="Abertos",Meu Stream HLS\nhttps://exemplo.com/stream/master.m3u8'}
              className="w-full p-3.5 rounded-xl bg-[#141821] border border-[#282E3A] text-xs font-mono text-white placeholder:text-[#777F91]"
            />

            <button
              type="button"
              disabled={m3uLoading || !m3uText.trim()}
              onClick={() => void handleParseM3u()}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
            >
              {m3uLoading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ListVideo className="w-4 h-4" />}
              Validar e listar canais/vídeos
            </button>

            {m3uError && <p className="text-xs text-[#F05252]">{m3uError}</p>}
          </div>

          {m3uEntries.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {m3uEntries.map((entry) => (
                <div
                  key={entry.id}
                  className="p-4 rounded-xl bg-[#141821] border border-[#282E3A] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-display text-sm font-semibold text-white truncate">{entry.title}</p>
                    <p className="text-[11px] text-[#777F91] truncate">
                      {entry.group} · {entry.format.toUpperCase()}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const { details, source } = makeDirectDetailsAndSource({
                        id: entry.id,
                        title: entry.title,
                        url: entry.url,
                        format: entry.format,
                        providerName: `Playlist M3U (${entry.group})`,
                        posterUrl: entry.logo,
                      });
                      onStartPlayback(details, source);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Abrir
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* DIRECT URL TAB */}
      {activeTab === 'direct' && (
        <form onSubmit={handlePlayDirectUrl} className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-4 max-w-2xl">
          <h2 className="font-display text-base font-bold text-white">Reproduzir URL direta autorizada</h2>
          <p className="text-xs text-[#777F91]">
            Abra diretamente qualquer link HLS (.m3u8), MP4 ou WebM de sua propriedade ou domínio público no player cinematográfico com suporte a legendas e Watch Party.
          </p>

          <label className="block space-y-1.5 text-xs">
            <span className="text-[#A8ADBD] font-medium">Título (opcional)</span>
            <input
              type="text"
              value={directTitle}
              onChange={(e) => setDirectTitle(e.target.value)}
              placeholder="Ex: Curta independente em 1080p"
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
            />
          </label>

          <label className="block space-y-1.5 text-xs">
            <span className="text-[#A8ADBD] font-medium">URL do stream (.m3u8, .mp4, .webm)</span>
            <input
              type="url"
              required
              value={directUrl}
              onChange={(e) => setDirectUrl(e.target.value)}
              placeholder="https://..."
              className="w-full px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm font-mono"
            />
          </label>

          {directError && <p className="text-xs text-[#F05252]">{directError}</p>}

          <button
            type="submit"
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer"
          >
            <Play className="w-4 h-4 fill-current" />
            Abrir no Player
          </button>
        </form>
      )}

      {/* LOCAL FILES TAB */}
      {activeTab === 'local' && (
        <div className="space-y-5">
          <div className="p-8 rounded-2xl bg-[#0D1017] border border-dashed border-[#282E3A] hover:border-[#7755FF] transition-colors text-center space-y-3">
            <FileVideo className="w-10 h-10 text-[#A58AFF] mx-auto" />
            <h2 className="font-display text-base font-bold text-white">Reprodutor de arquivos locais (100% privado)</h2>
            <p className="text-xs text-[#A8ADBD] max-w-md mx-auto">
              Os arquivos selecionados são reproduzidos diretamente no seu dispositivo sem envio para nenhum servidor. Suporta MP4, WebM e legendas .VTT/.SRT no player.
            </p>
            <label className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer">
              <FolderOpen className="w-4 h-4" />
              Selecionar vídeos do dispositivo
              <input
                type="file"
                accept="video/mp4,video/webm,video/ogg,.mp4,.webm,.mkv"
                multiple
                onChange={handlePickLocalVideos}
                className="hidden"
              />
            </label>
          </div>

          {localFiles.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {localFiles.map((lf) => (
                <div
                  key={lf.id}
                  className="p-4 rounded-xl bg-[#141821] border border-[#282E3A] flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-display text-sm font-semibold text-white truncate">{lf.name}</p>
                    <p className="text-[11px] text-[#777F91] tabular-nums">
                      {lf.sizeMb} MB · Local Direct Play
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      const { details, source } = makeDirectDetailsAndSource({
                        id: lf.id,
                        title: lf.name.replace(/\.[^.]+$/, ''),
                        url: lf.url,
                        format: lf.format,
                        providerName: 'Arquivo Local',
                      });
                      onStartPlayback(details, source);
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold shrink-0 cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5 fill-current" />
                    Assistir
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};
