import React, { useState } from 'react';
import {
  Bookmark,
  CheckCircle2,
  Cloud,
  Download,
  Heart,
  History,
  Leaf,
  LogIn,
  LogOut,
  Plus,
  ShieldCheck,
  Tv,
  User,
  Users,
} from 'lucide-react';
import type { MediaItem } from '../shared/types.ts';
import { useLumina, type MediaEntryState } from '../context/LuminaContext.tsx';
import { MediaCard } from './MediaCard.tsx';
import { PWAInstallButton } from './PWAComponents.tsx';

interface ProfileSettingsViewProps {
  onOpenMediaId: (mediaId: string, preview?: MediaItem) => void;
  onJoinWatchParty: (roomCode: string) => void;
}

const AVATAR_COLORS = ['#7755FF', '#25D995', '#F5B942', '#F05252', '#3B82F6', '#EC4899'];

function entryToMediaItem(e: MediaEntryState): MediaItem {
  return {
    id: e.mediaKey,
    providerId: e.providerId || 'saved',
    providerName: e.providerId || 'Salvo',
    mediaType: e.mediaType,
    title: e.title,
    synopsis: '',
    year: e.year,
    genres: [],
    languages: [],
    posterUrl: e.posterUrl,
    hasAds: false,
    isFree: true,
    isPlayable: true,
    availability: 'free_ad_free',
    externalIds: {},
    provenance: ['Histórico do perfil'],
  };
}

export const ProfileSettingsView: React.FC<ProfileSettingsViewProps> = ({
  onOpenMediaId,
  onJoinWatchParty,
}) => {
  const {
    user,
    syncStatus,
    profiles,
    activeProfile,
    entries,
    ecoMode,
    adFreeOnly,
    tvMode,
    loginWithGoogle,
    logout,
    setActiveProfileId,
    createProfile,
    updateActiveProfilePrefs,
    setEcoMode,
    setAdFreeOnly,
    setTvMode,
    exportUserData,
  } = useLumina();

  const [subTab, setSubTab] = useState<'lists' | 'profiles' | 'prefs'>('lists');
  const [newProfName, setNewProfName] = useState('');
  const [newProfColor, setNewProfColor] = useState(AVATAR_COLORS[0]);
  const [newProfKids, setNewProfKids] = useState(false);
  const [partyCodeInput, setPartyCodeInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);

  const watchlistItems = entries.filter((e) => e.inWatchlist);
  const favoriteItems = entries.filter((e) => e.isFavorite);
  const historyItems = entries.filter((e) => e.progressSeconds > 0 || e.watched);

  const handleLogin = async () => {
    setAuthError(null);
    try {
      await loginWithGoogle();
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Não foi possível concluir o login.');
    }
  };

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newProfName.trim()) return;
    await createProfile({
      name: newProfName.trim(),
      avatarColor: newProfColor,
      isKids: newProfKids,
    });
    setNewProfName('');
    setNewProfKids(false);
  };

  const handleExportJson = () => {
    const json = exportUserData();
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `lumina-play-dados-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="max-w-[1440px] mx-auto px-5 sm:px-10 py-8 space-y-8">
      {/* Account & Sync Header */}
      <div className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] flex flex-col lg:flex-row lg:items-center justify-between gap-6">
        <div className="flex items-center gap-4">
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center font-display text-xl font-extrabold text-white shrink-0"
            style={{ backgroundColor: activeProfile.avatarColor }}
          >
            {activeProfile.name.slice(0, 1).toUpperCase()}
          </div>
          <div>
            <div className="flex items-center gap-2.5 flex-wrap">
              <h1 className="font-display text-xl sm:text-2xl font-bold text-white">
                {activeProfile.name}
              </h1>
              {activeProfile.isKids && (
                <span className="text-xs font-semibold text-[#25D995]">Perfil Infantil</span>
              )}
            </div>
            <p className="text-xs text-[#A8ADBD] mt-0.5 flex items-center gap-1.5">
              <Cloud className="w-3.5 h-3.5 text-[#A58AFF]" />
              {user
                ? `Sincronizado na nuvem como ${user.email} (${syncStatus === 'synced' ? 'em dia' : syncStatus})`
                : 'Modo Visitante ativo — seus dados ficam salvos localmente. Entre para sincronizar entre dispositivos.'}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <PWAInstallButton compact />
          {user ? (
            <button
              type="button"
              onClick={() => void logout()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#F05252] text-xs font-medium text-white cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              Sair da conta
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleLogin()}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-xs font-semibold text-white cursor-pointer"
            >
              <LogIn className="w-4 h-4" />
              Entrar com Google (opcional)
            </button>
          )}
        </div>
      </div>

      {authError && (
        <p className="text-xs text-[#F05252] bg-[#F05252]/10 border border-[#F05252]/30 rounded-xl p-3">
          {authError}
        </p>
      )}

      {/* Sub Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#282E3A] pb-3">
        {(
          [
            ['lists', 'Minha Lista & Histórico', Bookmark],
            ['profiles', `Perfis (${profiles.length})`, User],
            ['prefs', 'Preferências & Watch Party', ShieldCheck],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold cursor-pointer ${
              subTab === id
                ? 'bg-[#7755FF] text-white'
                : 'bg-[#141821] border border-[#282E3A] text-[#A8ADBD] hover:text-white'
            }`}
          >
            <Icon className="w-4 h-4" />
            {label}
          </button>
        ))}
      </div>

      {/* LISTS & HISTORY */}
      {subTab === 'lists' && (
        <div className="space-y-8">
          <section className="space-y-3">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Bookmark className="w-4 h-4 text-[#A58AFF]" />
              Minha Lista ({watchlistItems.length})
            </h2>
            {watchlistItems.length === 0 ? (
              <p className="text-xs text-[#777F91]">
                Nenhum título salvo ainda. Clique em "Minha Lista" em qualquer filme, série ou anime.
              </p>
            ) : (
              <div className="flex flex-wrap gap-4">
                {watchlistItems.map((e) => {
                  const m = entryToMediaItem(e);
                  return (
                    <MediaCard
                      key={e.entryId}
                      item={m}
                      onOpenDetails={() => onOpenMediaId(e.mediaKey, m)}
                    />
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <Heart className="w-4 h-4 text-[#F05252]" />
              Favoritos ({favoriteItems.length})
            </h2>
            {favoriteItems.length === 0 ? (
              <p className="text-xs text-[#777F91]">Você ainda não marcou nenhum favorito.</p>
            ) : (
              <div className="flex flex-wrap gap-4">
                {favoriteItems.map((e) => {
                  const m = entryToMediaItem(e);
                  return (
                    <MediaCard
                      key={e.entryId}
                      item={m}
                      onOpenDetails={() => onOpenMediaId(e.mediaKey, m)}
                    />
                  );
                })}
              </div>
            )}
          </section>

          <section className="space-y-3">
            <h2 className="font-display text-lg font-bold text-white flex items-center gap-2">
              <History className="w-4 h-4 text-[#25D995]" />
              Histórico de Reprodução ({historyItems.length})
            </h2>
            {historyItems.length === 0 ? (
              <p className="text-xs text-[#777F91]">Seu histórico aparecerá aqui assim que você iniciar um vídeo.</p>
            ) : (
              <div className="flex flex-wrap gap-4">
                {historyItems.map((e) => {
                  const m = entryToMediaItem(e);
                  return (
                    <MediaCard
                      key={e.entryId}
                      item={m}
                      variant="continue"
                      onOpenDetails={() => onOpenMediaId(e.mediaKey, m)}
                    />
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* PROFILES */}
      {subTab === 'profiles' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="space-y-3">
            <h2 className="font-display text-base font-bold text-white">Selecionar perfil ativo</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {profiles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => setActiveProfileId(p.id)}
                  className={`p-4 rounded-xl border text-left flex items-center gap-3 transition-colors cursor-pointer ${
                    p.id === activeProfile.id
                      ? 'bg-[#7755FF]/15 border-[#7755FF]'
                      : 'bg-[#141821] border-[#282E3A] hover:border-[#A58AFF]'
                  }`}
                >
                  <div
                    className="w-10 h-10 rounded-xl flex items-center justify-center font-display font-bold text-white shrink-0"
                    style={{ backgroundColor: p.avatarColor }}
                  >
                    {p.name.slice(0, 1).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-display text-sm font-semibold text-white truncate">{p.name}</p>
                    <p className="text-[11px] text-[#777F91]">
                      {p.isKids ? 'Infantil' : 'Padrão'} · Áudio {p.preferredAudio}
                    </p>
                  </div>
                  {p.id === activeProfile.id && <CheckCircle2 className="w-4 h-4 text-[#25D995] shrink-0" />}
                </button>
              ))}
            </div>
          </div>

          <form
            onSubmit={(e) => void handleCreateProfile(e)}
            className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-4"
          >
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Plus className="w-4 h-4 text-[#A58AFF]" />
              Criar novo perfil
            </h2>
            <label className="block space-y-1.5 text-xs">
              <span className="text-[#A8ADBD]">Nome do perfil</span>
              <input
                type="text"
                required
                maxLength={50}
                value={newProfName}
                onChange={(e) => setNewProfName(e.target.value)}
                placeholder="Ex: Família, Cinema Clássico..."
                className="w-full px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-sm"
              />
            </label>
            <div className="space-y-1.5">
              <span className="text-xs text-[#A8ADBD] block">Cor do avatar</span>
              <div className="flex items-center gap-2">
                {AVATAR_COLORS.map((c) => (
                  <button
                    key={c}
                    type="button"
                    aria-label={`Cor ${c}`}
                    onClick={() => setNewProfColor(c)}
                    className={`w-7 h-7 rounded-full border-2 cursor-pointer ${
                      newProfColor === c ? 'border-white scale-110' : 'border-transparent'
                    }`}
                    style={{ backgroundColor: c }}
                  />
                ))}
              </div>
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-white cursor-pointer">
              <input
                type="checkbox"
                checked={newProfKids}
                onChange={(e) => setNewProfKids(e.target.checked)}
                className="accent-[#7755FF] w-4 h-4"
              />
              Ativar modo infantil (controle parental)
            </label>
            <button
              type="submit"
              className="block px-5 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer"
            >
              Adicionar perfil
            </button>
          </form>
        </div>
      )}

      {/* PREFERENCES & WATCH PARTY */}
      {subTab === 'prefs' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-5">
            <h2 className="font-display text-base font-bold text-white">Experiência & Desempenho</h2>

            <div className="space-y-3 text-xs">
              <label className="flex items-center justify-between gap-4 p-3 rounded-xl bg-[#141821] border border-[#282E3A] cursor-pointer">
                <div className="flex items-center gap-3">
                  <ShieldCheck className="w-4 h-4 text-[#25D995] shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-white">Somente fontes sem anúncios</p>
                    <p className="text-[11px] text-[#777F91]">Filtra automaticamente conteúdos com publicidade.</p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={adFreeOnly}
                  onChange={(e) => setAdFreeOnly(e.target.checked)}
                  className="accent-[#7755FF] w-4 h-4"
                />
              </label>

              <label className="flex items-center justify-between gap-4 p-3 rounded-xl bg-[#141821] border border-[#282E3A] cursor-pointer">
                <div className="flex items-center gap-3">
                  <Leaf className="w-4 h-4 text-[#25D995] shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-white">Modo Econômico (PCs com 4 GB de RAM)</p>
                    <p className="text-[11px] text-[#777F91]">Desativa transições, rotação automática e animações.</p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={ecoMode}
                  onChange={(e) => setEcoMode(e.target.checked)}
                  className="accent-[#7755FF] w-4 h-4"
                />
              </label>

              <label className="flex items-center justify-between gap-4 p-3 rounded-xl bg-[#141821] border border-[#282E3A] cursor-pointer">
                <div className="flex items-center gap-3">
                  <Tv className="w-4 h-4 text-[#A58AFF] shrink-0" />
                  <div>
                    <p className="text-sm font-medium text-white">Modo TV / Controle Remoto</p>
                    <p className="text-[11px] text-[#777F91]">Ativa menu lateral recolhível e foco destacado para direcionais.</p>
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={tvMode}
                  onChange={(e) => setTvMode(e.target.checked)}
                  className="accent-[#7755FF] w-4 h-4"
                />
              </label>
            </div>

            <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#282E3A]">
              <label className="space-y-1 text-xs">
                <span className="text-[#A8ADBD]">Idioma de áudio padrão</span>
                <select
                  value={activeProfile.preferredAudio}
                  onChange={(e) => void updateActiveProfilePrefs({ preferredAudio: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-xs"
                >
                  <option value="pt-BR">Português (Brasil)</option>
                  <option value="en">Inglês / Original</option>
                  <option value="es">Espanhol</option>
                  <option value="ja">Japonês</option>
                </select>
              </label>
              <label className="space-y-1 text-xs">
                <span className="text-[#A8ADBD]">Idioma de legenda padrão</span>
                <select
                  value={activeProfile.preferredSubtitle}
                  onChange={(e) => void updateActiveProfilePrefs({ preferredSubtitle: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg bg-[#141821] border border-[#282E3A] text-white text-xs"
                >
                  <option value="pt-BR">Português (Brasil)</option>
                  <option value="en">Inglês</option>
                  <option value="es">Espanhol</option>
                  <option value="off">Desativada</option>
                </select>
              </label>
            </div>

            <div className="pt-2 border-t border-[#282E3A]">
              <button
                type="button"
                onClick={handleExportJson}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#141821] border border-[#282E3A] hover:border-[#7755FF] text-xs font-medium text-white cursor-pointer"
              >
                <Download className="w-4 h-4 text-[#A58AFF]" />
                Exportar meus dados (JSON)
              </button>
            </div>
          </div>

          <div className="p-6 rounded-2xl bg-[#0D1017] border border-[#282E3A] space-y-4">
            <h2 className="font-display text-base font-bold text-white flex items-center gap-2">
              <Users className="w-4 h-4 text-[#A58AFF]" />
              Entrar em sala Watch Party
            </h2>
            <p className="text-xs text-[#A8ADBD] leading-relaxed">
              Recebeu um código de convite de 6 caracteres? Digite abaixo para sincronizar a reprodução em tempo real com seus amigos.
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (partyCodeInput.trim().length >= 4) {
                  onJoinWatchParty(partyCodeInput.trim().toUpperCase());
                }
              }}
              className="flex gap-2"
            >
              <input
                type="text"
                maxLength={10}
                value={partyCodeInput}
                onChange={(e) => setPartyCodeInput(e.target.value.toUpperCase())}
                placeholder="Ex: A7K9P2"
                className="flex-1 px-3.5 py-2.5 rounded-lg bg-[#141821] border border-[#282E3A] text-sm font-mono uppercase text-white focus:outline-none focus:border-[#7755FF]"
              />
              <button
                type="submit"
                disabled={partyCodeInput.trim().length < 4}
                className="px-5 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-xs font-semibold cursor-pointer disabled:opacity-40"
              >
                Conectar
              </button>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
