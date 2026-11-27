import React, { useEffect, useRef, useState } from 'react';
import {
  FileVideo,
  Link2,
  LogOut,
  MessageSquare,
  Mic,
  MonitorUp,
  SlidersHorizontal,
  Video,
} from 'lucide-react';
import type { QualityPreset } from '../../shared/types';
import { QUALITY_ORDER, QUALITY_PROFILES } from '../lib/webrtcConfig';

interface ControlBarProps {
  micOn: boolean;
  camOn: boolean;
  isScreenSharing: boolean;
  canControl: boolean;
  quality: QualityPreset;
  isChatOpen: boolean;
  unreadCount: number;
  onToggleMic: () => void;
  onToggleCam: () => void;
  onScreenShareClick: () => void;
  onChooseFileClick: () => void;
  onToggleSourceInput: () => void;
  onChangeQuality: (preset: QualityPreset) => void;
  onToggleChat: () => void;
  onLeaveRoom: () => void;
}

export const ControlBar: React.FC<ControlBarProps> = ({
  micOn,
  camOn,
  isScreenSharing,
  canControl,
  quality,
  isChatOpen,
  unreadCount,
  onToggleMic,
  onToggleCam,
  onScreenShareClick,
  onChooseFileClick,
  onToggleSourceInput,
  onChangeQuality,
  onToggleChat,
  onLeaveRoom,
}) => {
  const [qualityOpen, setQualityOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!qualityOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setQualityOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [qualityOpen]);

  const activeProfile = QUALITY_PROFILES[quality];

  return (
    <footer className="relative z-[9999] w-full shrink-0 pb-[calc(84px+env(safe-area-inset-bottom))]">
      <div className="max-w-6xl mx-auto rounded-3xl sm:rounded-full glossy-surface border border-[#0D0D0D]/40 px-3 sm:px-5 py-2.5 flex items-center justify-between gap-2 overflow-x-auto no-scrollbar text-[#CBCFCD]">
        {/* Call Controls: Mic & Camera (NO speaker mute button by design) */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleMic}
            aria-label={micOn ? 'Turn microphone off' : 'Turn microphone on'}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-full border text-xs font-medium text-[#CBCFCD] transition-all duration-150 min-h-[44px] whitespace-nowrap shrink-0 ${
              micOn
                ? 'bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border-[#CBCFCD]/20'
                : 'bg-[#2A2D2C] hover:bg-[#0D0D0D]/50 border-[#CBCFCD]/15'
            }`}
          >
            <span className="relative inline-flex items-center justify-center">
              <Mic className="w-4 h-4 text-[#CBCFCD]" />
              {!micOn && (
                <span
                  aria-hidden="true"
                  className="absolute w-5 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full shadow-[0_0_6px_rgba(242,100,78,0.85)]"
                />
              )}
            </span>
            <span className="hidden sm:inline">{micOn ? 'Mic On' : 'Mic Off'}</span>
            {micOn && <span className="w-1.5 h-1.5 rounded-full coral-glow-dot" aria-hidden="true" />}
          </button>

          <button
            type="button"
            onClick={onToggleCam}
            aria-label={camOn ? 'Turn camera off' : 'Turn camera on'}
            className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-full border text-xs font-medium text-[#CBCFCD] transition-all duration-150 min-h-[44px] whitespace-nowrap shrink-0 ${
              camOn
                ? 'bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border-[#CBCFCD]/20'
                : 'bg-[#2A2D2C] hover:bg-[#0D0D0D]/50 border-[#CBCFCD]/15'
            }`}
          >
            <span className="relative inline-flex items-center justify-center">
              <Video className="w-4 h-4 text-[#CBCFCD]" />
              {!camOn && (
                <span
                  aria-hidden="true"
                  className="absolute w-5 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full shadow-[0_0_6px_rgba(242,100,78,0.85)]"
                />
              )}
            </span>
            <span className="hidden sm:inline">{camOn ? 'Cam On' : 'Cam Off'}</span>
            {camOn && <span className="w-1.5 h-1.5 rounded-full coral-glow-dot" aria-hidden="true" />}
          </button>
        </div>

        {/* Cinema Source & Quality Controls */}
        <div className="flex items-center gap-2 shrink-0">
          {canControl && (
            <>
              <button
                type="button"
                onClick={onToggleSourceInput}
                aria-label="Paste video link"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-transparent hover:bg-[#CBCFCD]/10 border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] transition-colors duration-150 min-h-[44px] whitespace-nowrap shrink-0"
              >
                <Link2 className="w-4 h-4" />
                <span className="hidden md:inline">Link</span>
              </button>

              <button
                type="button"
                onClick={onChooseFileClick}
                aria-label="Choose video file"
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-transparent hover:bg-[#CBCFCD]/10 border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] transition-colors duration-150 min-h-[44px] whitespace-nowrap shrink-0"
              >
                <FileVideo className="w-4 h-4" />
                <span className="hidden md:inline">Choose File</span>
              </button>

              <div className="flex flex-col items-center shrink-0">
                <button
                  type="button"
                  onClick={onScreenShareClick}
                  aria-label={isScreenSharing ? 'Stop screen share' : 'Share screen'}
                  className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-full border text-xs font-medium text-[#CBCFCD] transition-colors duration-150 min-h-[44px] whitespace-nowrap shrink-0 ${
                    isScreenSharing
                      ? 'bg-[#0D0D0D] border-[#F2644E]/70'
                      : 'bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border-[#CBCFCD]/20'
                  }`}
                >
                  <MonitorUp className="w-4 h-4" />
                  <span className="hidden md:inline">
                    {isScreenSharing ? 'Stop Share' : 'Share Screen'}
                  </span>
                </button>
                <span
                  className={`mt-1 h-[2px] rounded-full coral-glow-strip transition-all duration-200 ${
                    isScreenSharing ? 'w-14 opacity-100' : 'w-10 opacity-75'
                  }`}
                  aria-hidden="true"
                />
              </div>
            </>
          )}

          {/* Quality Selector */}
          <div className="relative" ref={popoverRef}>
            <button
              type="button"
              onClick={() => setQualityOpen((o) => !o)}
              aria-label="Stream quality settings"
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-transparent hover:bg-[#CBCFCD]/10 border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] transition-colors duration-150 min-h-[44px] whitespace-nowrap shrink-0"
            >
              <SlidersHorizontal className="w-4 h-4" />
              <span className="font-mono-tabular">{activeProfile.shortLabel}</span>
            </button>

            {qualityOpen && (
              <div className="fixed sm:absolute bottom-[calc(152px+env(safe-area-inset-bottom))] sm:bottom-14 right-3 sm:right-0 w-72 rounded-3xl glossy-surface border border-[#CBCFCD]/20 p-3.5 z-[9999] text-[#CBCFCD]">
                <div className="px-2 py-1.5 border-b border-[#CBCFCD]/15 mb-2.5">
                  <p className="font-display text-xs font-bold uppercase tracking-wide text-[#CBCFCD]">
                    STREAM QUALITY
                  </p>
                  <p className="text-[11px] font-light text-[#CBCFCD]/70 mt-1">
                    Applies to screen share &amp; local file streams up to 60 fps.
                  </p>
                </div>

                <div className="space-y-1.5">
                  {QUALITY_ORDER.map((presetId) => {
                    const item = QUALITY_PROFILES[presetId];
                    const selected = quality === presetId;
                    return (
                      <button
                        key={presetId}
                        type="button"
                        onClick={() => {
                          onChangeQuality(presetId);
                          setQualityOpen(false);
                        }}
                        className={`w-full text-left px-3.5 py-2.5 rounded-2xl border transition-colors ${
                          selected
                            ? 'bg-[#0D0D0D] border-[#CBCFCD]/35 text-[#CBCFCD]'
                            : 'bg-[#0D0D0D]/35 hover:bg-[#0D0D0D]/65 border-transparent text-[#CBCFCD]/85'
                        }`}
                      >
                        <div className="flex items-center justify-between text-xs font-medium">
                          <span>{item.label}</span>
                          {selected && (
                            <span className="w-2 h-2 rounded-full coral-glow-dot" aria-label="Selected" />
                          )}
                        </div>
                        <p className="text-[11px] font-light text-[#CBCFCD]/60 mt-0.5">{item.description}</p>
                      </button>
                    );
                  })}
                </div>

                <p className="mt-3 pt-2.5 border-t border-[#CBCFCD]/15 px-1 text-[11px] font-light leading-relaxed text-[#CBCFCD]/70">
                  Note: 2K and 4K need a fast internet connection (~25 to 30 Mbps upload for the host and similar download for viewers).
                </p>
              </div>
            )}
          </div>
        </div>

        {/* Chat & Leave Room */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onToggleChat}
            aria-label={isChatOpen ? 'Close chat' : 'Open chat'}
            className={`relative inline-flex items-center gap-2 px-4 py-2.5 rounded-full border text-xs font-medium text-[#CBCFCD] transition-colors duration-150 min-h-[44px] whitespace-nowrap shrink-0 ${
              isChatOpen
                ? 'bg-[#0D0D0D] border-[#CBCFCD]/35'
                : 'bg-transparent hover:bg-[#CBCFCD]/10 border-[#CBCFCD]/25'
            }`}
          >
            <MessageSquare className="w-4 h-4" />
            <span className="hidden sm:inline">Chat</span>
            {!isChatOpen && unreadCount > 0 && (
              <span
                aria-label={`${unreadCount} unread messages`}
                className="ml-0.5 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded-full coral-glow-dot text-[#0D0D0D] text-[10px] font-mono-tabular font-semibold leading-none"
              >
                {unreadCount > 99 ? '99+' : unreadCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onLeaveRoom}
            aria-label="Leave room"
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-transparent hover:bg-[#CBCFCD]/10 border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] transition-colors duration-150 min-h-[44px] whitespace-nowrap shrink-0"
          >
            <LogOut className="w-4 h-4" />
            <span className="hidden sm:inline">Leave</span>
          </button>
        </div>
      </div>
    </footer>
  );
};
