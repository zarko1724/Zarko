import React from 'react';
import { RefreshCw, WifiOff } from 'lucide-react';

interface OfflineScreenProps {
  onRetry?: () => void;
}

export const OfflineScreen: React.FC<OfflineScreenProps> = ({ onRetry }) => {
  const handleRetry = () => {
    if (onRetry) {
      onRetry();
    } else {
      window.location.reload();
    }
  };

  return (
    <div className="min-h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col justify-between px-5 py-6 sm:px-10 sm:py-8">
      <header className="w-full max-w-5xl mx-auto flex items-center justify-between gap-4">
        <span className="font-display text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#0D0D0D] whitespace-nowrap shrink-0">
          ZARKO STUDIO
        </span>
      </header>

      <main className="w-full max-w-md mx-auto my-auto text-center py-8">
        <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-7 sm:p-8 text-[#CBCFCD]">
          <div className="w-11 h-11 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 flex items-center justify-center mx-auto mb-4">
            <WifiOff className="w-5 h-5 text-[#F2644E]" />
          </div>

          <h1 className="font-display text-xl sm:text-2xl font-extrabold uppercase tracking-tight text-[#CBCFCD]">
            YOU&apos;RE OFFLINE
          </h1>

          <p className="mt-3 text-xs sm:text-sm font-light text-[#CBCFCD]/75 leading-relaxed">
            ZARKO Studio needs an internet connection to create or join a watch party. Check your Wi-Fi or mobile data and try again.
          </p>

          <div className="mt-6 flex flex-col items-center">
            <button
              type="button"
              onClick={handleRetry}
              className="w-full inline-flex items-center justify-center gap-2 px-6 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/15 text-xs sm:text-sm font-medium text-[#CBCFCD] transition-all duration-200 min-h-[46px]"
            >
              <RefreshCw className="w-4 h-4 text-[#F2644E]" />
              <span>Try Again</span>
            </button>
            <span className="mt-2 h-[2px] w-16 rounded-full coral-glow-strip" aria-hidden="true" />
          </div>
        </div>
      </main>

      <footer className="w-full max-w-5xl mx-auto text-center text-xs font-light text-[#0D0D0D]/55 py-2">
        Waiting for connection...
      </footer>
    </div>
  );
};
