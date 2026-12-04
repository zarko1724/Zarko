import React, { useEffect, useRef } from 'react';
import { Captions, Check, Settings } from 'lucide-react';
import type { QualityOption } from '../lib/playerPreferences';

interface PlayerExtraControlsProps {
  captionsEnabled: boolean;
  captionsAvailable: boolean;
  onToggleCaptions: () => void;
  selectedQualityId: string;
  activeQualityLabel?: string | null;
  qualityOptions: QualityOption[];
  onSelectQuality: (option: QualityOption) => void;
  isMenuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
  variant?: 'normal' | 'fullscreen';
  onInteract?: () => void;
}

const AUTO_OPTION: QualityOption = {
  id: 'auto',
  label: 'Auto',
  height: 0,
};

export const PlayerExtraControls: React.FC<PlayerExtraControlsProps> = ({
  captionsEnabled,
  captionsAvailable,
  onToggleCaptions,
  selectedQualityId,
  activeQualityLabel,
  qualityOptions,
  onSelectQuality,
  isMenuOpen,
  onMenuOpenChange,
  variant = 'normal',
  onInteract,
}) => {
  const menuContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isMenuOpen) return;

    const handlePointerDown = (e: PointerEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        onMenuOpenChange(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onMenuOpenChange(false);
      }
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMenuOpen, onMenuOpenChange]);

  const baseBtnBg =
    variant === 'fullscreen'
      ? 'bg-[#0D0D0D]/85 hover:bg-[#0D0D0D]'
      : 'bg-[#0D0D0D] hover:bg-[#0D0D0D]/80';

  const baseBorder =
    variant === 'fullscreen' ? 'border-[#CBCFCD]/25' : 'border-[#CBCFCD]/20';

  const isManualQuality = selectedQualityId !== 'auto';

  return (
    <div ref={menuContainerRef} className="relative flex items-center gap-1.5 sm:gap-2 shrink-0">
      {/* Captions (CC) On/Off Button */}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onInteract?.();
          onToggleCaptions();
        }}
        aria-pressed={captionsEnabled}
        aria-label={captionsEnabled ? 'Turn captions off' : 'Turn captions on'}
        title={
          !captionsAvailable
            ? captionsEnabled
              ? 'Captions: On (none detected for this video)'
              : 'Captions: Off (none detected for this video)'
            : captionsEnabled
              ? 'Captions: On'
              : 'Captions: Off'
        }
        className={`relative w-8 h-8 rounded-full ${baseBtnBg} border flex flex-col items-center justify-center transition-colors shrink-0 ${
          captionsEnabled
            ? 'border-[#F2644E]/75 text-[#CBCFCD]'
            : `${baseBorder} text-[#CBCFCD]/65`
        }`}
      >
        <Captions
          className={`w-3.5 h-3.5 ${captionsEnabled ? 'text-[#F2644E]' : 'text-[#CBCFCD]/75'}`}
        />
        {captionsEnabled && (
          <span
            className="mt-[1px] w-3 h-[2px] rounded-full coral-glow-strip"
            aria-hidden="true"
          />
        )}
      </button>

      {/* Quality Control (Settings Gear) Button + Upward Menu */}
      <div className="relative shrink-0">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onInteract?.();
            onMenuOpenChange(!isMenuOpen);
          }}
          aria-expanded={isMenuOpen}
          aria-haspopup="menu"
          aria-label="Video quality settings"
          title={`Quality: ${
            selectedQualityId === 'auto'
              ? activeQualityLabel
                ? `Auto (${activeQualityLabel})`
                : 'Auto'
              : qualityOptions.find((q) => q.id === selectedQualityId)?.label || 'Auto'
          }`}
          className={`relative w-8 h-8 rounded-full ${baseBtnBg} border flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
            isMenuOpen || isManualQuality ? 'border-[#CBCFCD]/50' : baseBorder
          }`}
        >
          <Settings className="w-3.5 h-3.5" />
          {isManualQuality && (
            <span
              className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full coral-glow-dot"
              aria-hidden="true"
            />
          )}
        </button>

        {isMenuOpen && (
          <div
            role="menu"
            aria-label="Video quality options"
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => {
              e.stopPropagation();
              onInteract?.();
            }}
            className="absolute bottom-full right-0 mb-2 z-50 min-w-[152px] max-h-[220px] overflow-y-auto rounded-2xl bg-[#2A2D2C]/95 border border-[#CBCFCD]/20 p-1.5 shadow-2xl backdrop-blur-md text-[#CBCFCD]"
          >
            <div className="px-2.5 py-1 text-[10px] font-display font-bold uppercase tracking-wider text-[#CBCFCD]/55 border-b border-[#CBCFCD]/10 mb-1">
              Quality
            </div>

            {/* Auto Option */}
            <button
              type="button"
              role="menuitemradio"
              aria-checked={selectedQualityId === 'auto'}
              onClick={() => {
                onInteract?.();
                onSelectQuality(AUTO_OPTION);
                onMenuOpenChange(false);
              }}
              className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-xl text-xs transition-colors min-h-[34px] whitespace-nowrap ${
                selectedQualityId === 'auto'
                  ? 'bg-[#0D0D0D] text-[#CBCFCD] font-medium'
                  : 'hover:bg-[#0D0D0D]/55 text-[#CBCFCD]/80 font-light'
              }`}
            >
              <span className="flex items-center gap-1.5">
                <span>Auto</span>
                {selectedQualityId === 'auto' && activeQualityLabel && (
                  <span className="text-[10px] font-mono-tabular text-[#CBCFCD]/55">
                    ({activeQualityLabel})
                  </span>
                )}
              </span>
              {selectedQualityId === 'auto' && (
                <Check className="w-3.5 h-3.5 text-[#F2644E] shrink-0" />
              )}
            </button>

            {/* Actual Video Renditions */}
            {qualityOptions.map((option) => {
              const isSelected = selectedQualityId === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={isSelected}
                  onClick={() => {
                    onInteract?.();
                    onSelectQuality(option);
                    onMenuOpenChange(false);
                  }}
                  className={`w-full flex items-center justify-between gap-3 px-2.5 py-1.5 rounded-xl text-xs transition-colors min-h-[34px] whitespace-nowrap ${
                    isSelected
                      ? 'bg-[#0D0D0D] text-[#CBCFCD] font-medium'
                      : 'hover:bg-[#0D0D0D]/55 text-[#CBCFCD]/80 font-light'
                  }`}
                >
                  <span className="font-mono-tabular">{option.label}</span>
                  {isSelected && (
                    <Check className="w-3.5 h-3.5 text-[#F2644E] shrink-0" />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
