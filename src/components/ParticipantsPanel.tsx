import React from 'react';
import { CheckCircle2, Clock, Film, Tv, X } from 'lucide-react';
import type { Participant, WatchMode } from '../../shared/types';

interface ParticipantsPanelProps {
  isOpen: boolean;
  roomId: string;
  mode: WatchMode;
  participants: Participant[];
  selfId: string;
  onOpenInvite: () => void;
  onClose: () => void;
}

export const ParticipantsPanel: React.FC<ParticipantsPanelProps> = ({
  isOpen,
  roomId,
  mode,
  participants,
  selfId,
  onOpenInvite,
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
            <p className="text-[11px] font-mono-tabular text-[#CBCFCD]/65 mt-1">
              Room code · {roomId}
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

        <div className="px-5 py-3 border-b border-[#CBCFCD]/15 bg-[#0D0D0D]/25 flex items-center justify-between gap-3">
          <p className="text-[11px] font-light text-[#CBCFCD]/75">
            Share code <span className="font-mono-tabular font-medium text-[#CBCFCD]">{roomId}</span> or send an invite link.
          </p>
          <button
            type="button"
            onClick={onOpenInvite}
            className="px-3.5 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-[11px] font-medium text-[#CBCFCD] transition-colors shrink-0"
          >
            Invite
          </button>
        </div>

        {/* Participant List */}
        <ul className="max-h-72 overflow-y-auto divide-y divide-[#CBCFCD]/10">
          {participants.map((p) => {
            const isMe = p.id === selfId;
            const fileReady = Boolean(p.fileInfo?.ready);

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
                  <p className="text-[11px] font-light text-[#CBCFCD]/60 truncate flex items-center gap-1.5 mt-0.5">
                    <span>{p.isHost ? 'Host' : 'Guest'}</span>
                    <span aria-hidden="true">·</span>
                    {mode === 'youtube' ? (
                      <span className="inline-flex items-center gap-1 truncate text-[#CBCFCD]/85">
                        <Tv className="w-3 h-3 shrink-0" />
                        <span>{p.adPlaying ? 'Watching ad' : 'YouTube Link'}</span>
                      </span>
                    ) : fileReady ? (
                      <span className="inline-flex items-center gap-1 truncate text-[#CBCFCD]/85">
                        <Film className="w-3 h-3 shrink-0" />
                        <span className="truncate">{p.fileInfo?.name}</span>
                      </span>
                    ) : (
                      <span>Choosing movie file...</span>
                    )}
                  </p>
                </div>

                <div className="shrink-0 flex items-center">
                  {mode === 'youtube' ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#CBCFCD]">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#F2644E]" />
                      <span>{p.adPlaying ? 'Ad' : 'Active'}</span>
                    </span>
                  ) : fileReady ? (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#CBCFCD]">
                      <CheckCircle2 className="w-3.5 h-3.5 text-[#F2644E]" />
                      <span>Ready</span>
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[#CBCFCD]/55">
                      <Clock className="w-3.5 h-3.5" />
                      <span>Waiting</span>
                    </span>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
};
