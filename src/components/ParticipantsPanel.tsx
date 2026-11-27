import React from 'react';
import { Check, Copy, Mic, Video, X } from 'lucide-react';
import type { Participant } from '../../shared/types';

interface ParticipantsPanelProps {
  isOpen: boolean;
  roomId: string;
  participants: Participant[];
  socketId: string | null;
  isHost: boolean;
  guestsCanControl: boolean;
  copied: boolean;
  onCopyInvite: () => void;
  onToggleGuestControl: (allow: boolean) => void;
  onClose: () => void;
}

export const ParticipantsPanel: React.FC<ParticipantsPanelProps> = ({
  isOpen,
  roomId,
  participants,
  socketId,
  isHost,
  guestsCanControl,
  copied,
  onCopyInvite,
  onToggleGuestControl,
  onClose,
}) => {
  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-end p-4 sm:p-6 bg-[#0D0D0D]/55 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-sm mt-12 rounded-3xl glossy-surface border border-[#CBCFCD]/20 overflow-hidden text-[#CBCFCD]"
      >
        <div className="flex items-center justify-between px-5 py-4 border-b border-[#CBCFCD]/15">
          <div>
            <h2 className="font-display text-xs font-bold uppercase tracking-wider text-[#CBCFCD]">
              PARTICIPANTS ({participants.length})
            </h2>
            <p className="text-[11px] font-mono-tabular text-[#CBCFCD]/60 mt-1">
              Room · {roomId}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close participants"
            className="p-2 rounded-full bg-[#0D0D0D]/60 hover:bg-[#0D0D0D] border border-[#CBCFCD]/20 text-[#CBCFCD] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Invite link action */}
        <div className="p-5 border-b border-[#CBCFCD]/15">
          <div className="flex flex-col items-center">
            <button
              type="button"
              onClick={onCopyInvite}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[44px]"
            >
              {copied ? <Check className="w-4 h-4 text-[#F2644E]" /> : <Copy className="w-4 h-4" />}
              <span>{copied ? 'Invite Link Copied' : 'Copy Invite Link'}</span>
            </button>
            <span className="mt-1.5 h-[2px] w-16 rounded-full coral-glow-strip" aria-hidden="true" />
          </div>

          {/* Host Playback Permission Toggle */}
          <div className="mt-5 flex items-center justify-between gap-3">
            <div>
              <p className="text-xs font-medium text-[#CBCFCD]">
                Guest playback control
              </p>
              <p className="text-[11px] font-light text-[#CBCFCD]/65 mt-0.5">
                {guestsCanControl
                  ? 'All guests can play, pause, seek, and load sources.'
                  : 'Only the host controls playback.'}
              </p>
            </div>

            {isHost ? (
              <button
                type="button"
                role="switch"
                aria-checked={guestsCanControl}
                onClick={() => onToggleGuestControl(!guestsCanControl)}
                className={`w-12 h-6 rounded-full border border-[#CBCFCD]/25 p-0.5 transition-colors shrink-0 ${
                  guestsCanControl ? 'bg-[#0D0D0D]' : 'bg-[#0D0D0D]/45'
                }`}
              >
                <span
                  className={`block w-4.5 h-4.5 rounded-full transition-all duration-150 ${
                    guestsCanControl
                      ? 'translate-x-6 coral-glow-dot'
                      : 'translate-x-0 bg-[#CBCFCD]/75'
                  }`}
                />
              </button>
            ) : (
              <span className="text-[11px] text-[#CBCFCD]/70 shrink-0">
                {guestsCanControl ? 'Allowed' : 'Host only'}
              </span>
            )}
          </div>
        </div>

        {/* Participant List */}
        <ul className="max-h-72 overflow-y-auto divide-y divide-[#CBCFCD]/10">
          {participants.map((p) => {
            const isMe = p.id === socketId;
            return (
              <li
                key={p.id}
                className="flex items-center justify-between gap-3 px-5 py-3.5"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium text-[#CBCFCD] truncate">
                    {p.name}
                    {isMe ? ' (You)' : ''}
                  </p>
                  <p className="text-[11px] font-light text-[#CBCFCD]/60">
                    {p.isHost ? 'Host' : 'Guest'}
                    {p.isPresenting ? ' · Presenting' : ''}
                  </p>
                </div>

                <div className="flex items-center gap-3 shrink-0 text-[#CBCFCD]">
                  <span className="relative inline-flex items-center justify-center">
                    <Mic className={`w-3.5 h-3.5 ${p.micOn ? 'opacity-100' : 'opacity-65'}`} />
                    {!p.micOn && (
                      <span
                        aria-hidden="true"
                        className="absolute w-4 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full"
                      />
                    )}
                  </span>

                  <span className="relative inline-flex items-center justify-center">
                    <Video className={`w-3.5 h-3.5 ${p.camOn ? 'opacity-100' : 'opacity-65'}`} />
                    {!p.camOn && (
                      <span
                        aria-hidden="true"
                        className="absolute w-4 h-[1.5px] bg-[#F2644E] -rotate-45 rounded-full"
                      />
                    )}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};
