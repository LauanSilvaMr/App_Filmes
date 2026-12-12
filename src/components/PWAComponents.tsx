import React, { useState } from 'react';
import { Download, Share, PlusSquare, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  compact?: boolean;
  className?: string;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false, className = '' }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSModal, setShowIOSModal] = useState(false);

  if (isInstalled) return null;
  if (!isInstallable && !isIOS) return null;

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else if (isIOS) {
      setShowIOSModal(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={`inline-flex items-center justify-center gap-2 rounded-lg border border-[#7755FF]/60 bg-[#7755FF]/15 hover:bg-[#7755FF]/25 text-[#A58AFF] hover:text-white font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
          compact ? 'px-3 py-1.5 text-xs' : 'px-4 py-2.5 text-sm'
        } ${className}`}
      >
        <Download className="w-4 h-4 shrink-0" />
        <span>{compact ? 'Instalar app' : 'Instalar LUMINA PLAY'}</span>
      </button>

      {showIOSModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl bg-[#141821] border border-[#282E3A] p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 className="font-display text-lg font-bold text-white">Instalar no iPhone / iPad</h3>
                <p className="text-xs text-[#A8ADBD] mt-1">
                  Adicione o LUMINA PLAY à Tela de Início para abrir em tela cheia como aplicativo.
                </p>
              </div>
              <button
                type="button"
                aria-label="Fechar instruções"
                onClick={() => setShowIOSModal(false)}
                className="w-8 h-8 rounded-lg bg-[#1B202B] text-[#A8ADBD] hover:text-white inline-flex items-center justify-center cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <ol className="space-y-3 text-sm text-[#A8ADBD]">
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-[#7755FF]/20 text-[#A58AFF] font-mono text-xs font-bold inline-flex items-center justify-center shrink-0">
                  1
                </span>
                <span>
                  Toque no botão <strong className="text-white inline-flex items-center gap-1">Compartilhar <Share className="w-3.5 h-3.5" /></strong> na barra do Safari.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-[#7755FF]/20 text-[#A58AFF] font-mono text-xs font-bold inline-flex items-center justify-center shrink-0">
                  2
                </span>
                <span>
                  Role o menu e selecione <strong className="text-white inline-flex items-center gap-1">Adicionar à Tela de Início <PlusSquare className="w-3.5 h-3.5" /></strong>.
                </span>
              </li>
              <li className="flex items-start gap-3">
                <span className="w-6 h-6 rounded-md bg-[#7755FF]/20 text-[#A58AFF] font-mono text-xs font-bold inline-flex items-center justify-center shrink-0">
                  3
                </span>
                <span>Toque em <strong className="text-white">Adicionar</strong> no canto superior direito.</span>
              </li>
            </ol>

            <button
              type="button"
              onClick={() => setShowIOSModal(false)}
              className="w-full py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-sm font-semibold transition-colors cursor-pointer"
            >
              Entendi
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="sticky top-0 z-50 w-full bg-[#F5B942]/15 border-b border-[#F5B942]/40 backdrop-blur-md px-4 py-2 text-center"
    >
      <p className="inline-flex items-center gap-2 text-xs font-medium text-[#F5B942]">
        <WifiOff className="w-3.5 h-3.5 shrink-0" />
        Você está offline. Sua Minha Lista, histórico e vídeos locais continuam acessíveis; streams externos exigem conexão.
      </p>
    </div>
  );
};
