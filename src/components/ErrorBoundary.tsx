import React from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, State> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      message: error?.message || 'Ocorreu um erro inesperado na interface.',
    };
  }

  componentDidCatch(error: Error) {
    console.error('ErrorBoundary capturou falha:', error);
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    let friendly = 'Algo não saiu como esperado. Recarregue para continuar assistindo.';
    if (this.state.message.includes('Missing or insufficient permissions')) {
      friendly = 'Permissão de acesso negada para esta operação. Verifique se você está conectado com sua conta verificada.';
    }

    return (
      <div className="min-h-screen bg-[#07080C] text-white flex items-center justify-center p-6">
        <div className="max-w-md w-full bg-[#141821] border border-[#282E3A] rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-3 text-[#F05252]">
            <AlertTriangle className="w-6 h-6 shrink-0" />
            <h1 className="font-display text-lg font-bold text-white">Recuperação de erro</h1>
          </div>
          <p className="text-sm text-[#A8ADBD] leading-relaxed">{friendly}</p>
          <button
            onClick={() => {
              this.setState({ hasError: false, message: '' });
              window.location.reload();
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-[#7755FF] hover:bg-[#6644EE] text-white text-sm font-medium transition-colors"
          >
            <RotateCcw className="w-4 h-4" />
            Recarregar LUMINA PLAY
          </button>
        </div>
      </div>
    );
  }
}
