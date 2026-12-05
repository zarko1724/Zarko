import React from 'react';
import { Download, Share } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';

export const PWAInstallButton: React.FC = () => {
  const { isInstallable, isInstalled, isIOSSafari, install } = usePWAInstall();

  if (isInstalled) {
    return null;
  }

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/20 text-[11px] sm:text-xs font-medium text-[#CBCFCD] transition-colors whitespace-nowrap shrink-0 min-h-[32px]"
      >
        <Download className="w-3.5 h-3.5 text-[#F2644E]" />
        <span>Install App</span>
      </button>
    );
  }

  if (isIOSSafari) {
    return (
      <div
        role="note"
        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#0D0D0D]/8 border border-[#0D0D0D]/20 text-[11px] font-normal text-[#0D0D0D]/80 whitespace-nowrap shrink-0"
      >
        <Share className="w-3 h-3 text-[#F2644E] shrink-0" />
        <span>Tap Share, then Add to Home Screen</span>
      </div>
    );
  }

  return null;
};
