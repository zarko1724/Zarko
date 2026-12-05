import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileVideo, LogOut, Share2, Tv, Users, WifiOff, X } from 'lucide-react';
import { useWatchParty } from '../hooks/useWatchParty';
import { ChatPanel } from './ChatPanel';
import { InviteSection } from './InviteSection';
import { ParticipantsPanel } from './ParticipantsPanel';
import { VideoStage } from './VideoStage';
import { YouTubeStage } from './YouTubeStage';

interface RoomPageProps {
  roomId: string;
  displayName: string;
  participantId: string;
  isCreator?: boolean;
  onLeave: () => void;
}

export const RoomPage: React.FC<RoomPageProps> = ({
  roomId,
  displayName,
  participantId,
  isCreator = false,
  onLeave,
}) => {
  const [showParticipants, setShowParticipants] = useState(false);
  const [showInvite, setShowInvite] = useState(() => Boolean(isCreator));
  const [inviteDismissedOrToggled, setInviteDismissedOrToggled] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isFullscreenChatOpen, setIsFullscreenChatOpen] = useState(false);
  const [showJoinSavedToast, setShowJoinSavedToast] = useState(false);
  const joinToastShownRef = useRef(false);
  const joinToastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const isChatVisible = !isFullscreen || isFullscreenChatOpen;

  const {
    selfId,
    mode,
    joinError,
    roomClosed,
    roomState,
    participants,
    partnerOnline,
    partnerAdPlaying,
    bothReady,
    fileMismatchWarning,
    unreadCount,
    isOnline,
    connectionStatus,
    notice,
    clearNotice,
    chatError,
    clearChatError,
    partnerToast,
    clearPartnerToast,
    reportLocalFile,
    setAdPlayingState,
    switchMode,
    emitPlaybackAction,
    emitYouTubeAction,
    sendChatMessage,
    leaveRoom,
  } = useWatchParty({
    roomId,
    displayName,
    participantId,
    isChatVisible,
  });

  // Auto-hide the initial creator invite card once partner joins (if not manually toggled)
  useEffect(() => {
    if (partnerOnline && !inviteDismissedOrToggled && showInvite) {
      setShowInvite(false);
    }
  }, [partnerOnline, inviteDismissedOrToggled, showInvite]);

  // Show automatic corner toast for 2 seconds on joining a room
  useEffect(() => {
    if (joinError || !roomState || joinToastShownRef.current) return;
    joinToastShownRef.current = true;
    setShowJoinSavedToast(true);
    joinToastTimerRef.current = setTimeout(() => {
      joinToastTimerRef.current = undefined;
      setShowJoinSavedToast(false);
    }, 2000);
  }, [joinError, roomState]);

  useEffect(() => {
    return () => {
      if (joinToastTimerRef.current) {
        clearTimeout(joinToastTimerRef.current);
      }
    };
  }, []);

  const handleToggleInvite = () => {
    setInviteDismissedOrToggled(true);
    setShowInvite((open) => !open);
  };

  const handleCloseInvite = () => {
    setInviteDismissedOrToggled(true);
    setShowInvite(false);
  };

  const handleFullscreenChange = useCallback((fs: boolean) => {
    setIsFullscreen(fs);
    if (!fs) {
      setIsFullscreenChatOpen(false);
    }
  }, []);

  // When closed while inside the room, exit fullscreen, show message, and redirect to main page
  useEffect(() => {
    if (!roomClosed) return;
    if (typeof document !== 'undefined' && document.fullscreenElement) {
      document.exitFullscreen?.().catch(() => {});
    }
    const timer = setTimeout(() => {
      onLeave();
    }, 2200);
    return () => clearTimeout(timer);
  }, [roomClosed, onLeave]);

  const handleLeave = () => {
    void leaveRoom();
    onLeave();
  };

  if (joinError || roomClosed) {
    const isClosedState = roomClosed || joinError === 'This room has been closed';
    return (
      <div className="h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col justify-between p-5 sm:p-8">
        <header className="w-full max-w-4xl mx-auto flex items-center justify-between">
          <span className="font-display text-xs sm:text-sm font-extrabold uppercase tracking-[0.12em] text-[#0D0D0D]">
            ZARKO STUDIO
          </span>
        </header>

        <main className="w-full max-w-md mx-auto my-auto text-center">
          <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-7 sm:p-8 text-[#CBCFCD]">
            <h1 className="font-display text-xl sm:text-2xl font-extrabold uppercase tracking-tight">
              {isClosedState
                ? 'ROOM CLOSED'
                : joinError === 'Room not found.'
                  ? 'ROOM NOT FOUND'
                  : joinError === 'This room has ended.'
                    ? 'ROOM ENDED'
                    : joinError === 'Room is full'
                      ? 'ROOM IS FULL'
                      : 'UNABLE TO JOIN'}
            </h1>
            <p className="mt-3 text-sm font-light text-[#CBCFCD]/80">
              {isClosedState
                ? 'This room has been closed'
                : joinError === 'Room is full'
                  ? 'Room is full. Please ask the host or try another room.'
                  : joinError}
            </p>
            <div className="mt-6 flex flex-col items-center">
              <button
                type="button"
                onClick={handleLeave}
                className="px-7 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[44px]"
              >
                Back to Home
              </button>
              <span className="mt-2 h-[2px] w-16 rounded-full coral-glow-strip" aria-hidden="true" />
            </div>
          </div>
        </main>

        <div className="h-4" aria-hidden="true" />
      </div>
    );
  }

  if (!roomState) {
    return (
      <div className="h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col items-center justify-center p-6">
        <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 px-8 py-6 text-center text-[#CBCFCD]">
          <p className="font-display text-sm font-bold uppercase tracking-wider">
            JOINING ROOM
          </p>
          <p className="mt-2 text-xs font-light text-[#CBCFCD]/75">
            Connecting to Zarko Studio...
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      className={
        isFullscreen
          ? 'relative h-[100dvh] w-full bg-black text-[#CBCFCD] overflow-hidden'
          : 'relative h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col p-2.5 sm:p-4 gap-2 sm:gap-3 overflow-hidden pb-[max(0.625rem,env(safe-area-inset-bottom))]'
      }
    >
      {/* Top Matte Room Header */}
      {!isFullscreen && (
        <header className="z-30 w-full px-1 sm:px-2 py-0.5 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 sm:gap-3.5 min-w-0">
            <span className="font-display text-xs sm:text-sm font-extrabold uppercase tracking-[0.1em] text-[#0D0D0D] whitespace-nowrap shrink-0">
              ZARKO STUDIO
            </span>
            <span className="hidden sm:inline text-[#0D0D0D]/30" aria-hidden="true">
              /
            </span>
            <span className="text-xs font-mono-tabular font-medium text-[#0D0D0D]/80 truncate">
              {roomId}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            {/* Partner online/offline indicator */}
            <div className="hidden xs:inline-flex sm:inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#2A2D2C] border border-[#0D0D0D]/30 text-[11px] sm:text-xs font-medium text-[#CBCFCD] whitespace-nowrap">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  partnerOnline ? 'coral-glow-dot' : 'bg-[#CBCFCD]/40'
                }`}
                aria-hidden="true"
              />
              <span>{partnerOnline ? 'Partner online' : 'Partner offline'}</span>
            </div>

            <button
              type="button"
              onClick={handleToggleInvite}
              aria-label="Invite to room"
              aria-expanded={showInvite}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border text-xs font-medium transition-colors whitespace-nowrap shrink-0 min-h-[34px] ${
                showInvite
                  ? 'bg-[#0D0D0D] border-[#0D0D0D] text-[#CBCFCD]'
                  : 'bg-transparent hover:bg-[#0D0D0D]/5 border-[#0D0D0D]/35 text-[#0D0D0D]'
              }`}
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Invite</span>
            </button>

            <button
              type="button"
              onClick={() => setShowParticipants(true)}
              aria-label="Participants"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-transparent hover:bg-[#0D0D0D]/5 border border-[#0D0D0D]/35 text-xs font-medium text-[#0D0D0D] transition-colors whitespace-nowrap shrink-0 min-h-[34px]"
            >
              <Users className="w-3.5 h-3.5" />
              <span className="font-mono-tabular">{participants.length || 1}</span>
            </button>

            <button
              type="button"
              onClick={handleLeave}
              aria-label="Leave room"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full glossy-black-btn text-xs font-medium text-[#CBCFCD] transition-colors whitespace-nowrap shrink-0 min-h-[34px]"
            >
              <LogOut className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Leave</span>
            </button>
          </div>
        </header>
      )}

      {/* Invite Section inside the room */}
      {!isFullscreen && (
        <InviteSection
          isOpen={showInvite}
          roomId={roomId}
          onClose={handleCloseInvite}
        />
      )}

      {/* Reconnecting / Error Banner */}
      {!isFullscreen && (!isOnline || connectionStatus === 'reconnecting' || notice) && (
        <div className="z-30 rounded-full glossy-surface border border-[#CBCFCD]/20 px-4 py-1.5 flex items-center justify-between gap-3 text-xs text-[#CBCFCD] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            {!isOnline || connectionStatus === 'reconnecting' ? (
              <WifiOff className="w-3.5 h-3.5 text-[#F2644E] shrink-0" />
            ) : (
              <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            )}
            <span className="truncate">
              {!isOnline || connectionStatus === 'reconnecting'
                ? 'Connection lost — reconnecting to room...'
                : notice}
            </span>
          </div>
          {notice && isOnline && connectionStatus === 'connected' && (
            <button
              type="button"
              onClick={clearNotice}
              aria-label="Dismiss notice"
              className="p-1 rounded-full hover:bg-[#CBCFCD]/15 shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Main Layout: Mode Tabs + Active Player on Top / Left, Chat Directly Visible Below / Right */}
      <div
        className={
          isFullscreen
            ? 'w-full h-full'
            : 'relative flex-1 min-h-0 flex flex-col landscape:flex-row lg:flex-row gap-2.5 sm:gap-3.5 overflow-hidden'
        }
      >
        <main
          className={
            isFullscreen
              ? 'w-full h-full'
              : 'relative w-full h-[48dvh] sm:h-[52dvh] landscape:h-full landscape:flex-1 lg:h-full lg:flex-1 min-w-0 min-h-[180px] landscape:min-h-0 flex flex-col gap-2 shrink-0 landscape:shrink lg:shrink'
          }
        >
          {/* Separate Mode Tabs (never mixed in one box) */}
          {!isFullscreen && (
            <div
              role="tablist"
              aria-label="Watch mode"
              className="flex items-center gap-2 shrink-0 px-0.5"
            >
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'file'}
                onClick={() => void switchMode('file')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border text-xs font-medium transition-colors whitespace-nowrap min-h-[34px] ${
                  mode === 'file'
                    ? 'bg-[#0D0D0D] border-[#0D0D0D] text-[#CBCFCD]'
                    : 'bg-transparent hover:bg-[#0D0D0D]/5 border-[#0D0D0D]/30 text-[#0D0D0D]/80'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    mode === 'file' ? 'coral-glow-dot' : 'bg-[#0D0D0D]/30'
                  }`}
                  aria-hidden="true"
                />
                <FileVideo className="w-3.5 h-3.5" />
                <span>Watch from File</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mode === 'youtube'}
                onClick={() => void switchMode('youtube')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full border text-xs font-medium transition-colors whitespace-nowrap min-h-[34px] ${
                  mode === 'youtube'
                    ? 'bg-[#0D0D0D] border-[#0D0D0D] text-[#CBCFCD]'
                    : 'bg-transparent hover:bg-[#0D0D0D]/5 border-[#0D0D0D]/30 text-[#0D0D0D]/80'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    mode === 'youtube' ? 'coral-glow-dot' : 'bg-[#0D0D0D]/30'
                  }`}
                  aria-hidden="true"
                />
                <Tv className="w-3.5 h-3.5" />
                <span>Watch YouTube Link</span>
              </button>
            </div>
          )}

          {/* Active Mode Stage — switching unmounts & destroys the other player completely */}
          <div className="flex-1 min-h-0 flex flex-col">
            {mode === 'youtube' ? (
              <YouTubeStage
                participantId={selfId}
                partnerOnline={partnerOnline}
                partnerAdPlaying={partnerAdPlaying}
                partnerToast={partnerToast}
                ytPlayback={roomState?.ytPlayback ?? null}
                messages={roomState?.messages || []}
                unreadCount={unreadCount}
                chatError={chatError}
                isFullscreenChatOpen={isFullscreenChatOpen}
                onFullscreenChange={handleFullscreenChange}
                onToggleFullscreenChat={() => setIsFullscreenChatOpen((o) => !o)}
                onSendMessage={sendChatMessage}
                onClearChatError={clearChatError}
                onSetAdPlaying={setAdPlayingState}
                onEmitYouTubeAction={emitYouTubeAction}
                onDismissToast={clearPartnerToast}
              />
            ) : (
              <VideoStage
                participantId={selfId}
                bothReady={bothReady}
                partnerOnline={partnerOnline}
                fileMismatchWarning={fileMismatchWarning}
                partnerToast={partnerToast}
                playback={roomState?.playback ?? null}
                messages={roomState?.messages || []}
                unreadCount={unreadCount}
                chatError={chatError}
                isFullscreenChatOpen={isFullscreenChatOpen}
                onFullscreenChange={handleFullscreenChange}
                onToggleFullscreenChat={() => setIsFullscreenChatOpen((o) => !o)}
                onSendMessage={sendChatMessage}
                onClearChatError={clearChatError}
                onReportLocalFile={reportLocalFile}
                onEmitPlaybackAction={emitPlaybackAction}
                onDismissToast={clearPartnerToast}
              />
            )}
          </div>
        </main>

        {!isFullscreen && (
          <div className="flex-1 min-h-[140px] landscape:flex-none landscape:h-full landscape:min-h-0 lg:flex-none lg:h-full flex pb-[calc(60px+env(safe-area-inset-bottom))]">
            <ChatPanel
              variant="inline"
              messages={roomState?.messages || []}
              selfId={selfId}
              onSendMessage={sendChatMessage}
              chatError={chatError}
              onClearChatError={clearChatError}
            />
          </div>
        )}
      </div>

      {/* Participants Modal */}
      {!isFullscreen && (
        <ParticipantsPanel
          isOpen={showParticipants}
          roomId={roomId}
          mode={mode}
          participants={participants}
          selfId={selfId}
          onOpenInvite={() => {
            setShowParticipants(false);
            setInviteDismissedOrToggled(true);
            setShowInvite(true);
          }}
          onClose={() => setShowParticipants(false)}
        />
      )}

      {/* Automatic 2-second join notice toast */}
      {showJoinSavedToast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-14 right-3 sm:top-16 sm:right-5 z-50 pointer-events-none rounded-full glossy-surface border border-[#CBCFCD]/25 px-3.5 py-2 shadow-xl flex items-center gap-2 text-[11px] sm:text-xs font-light text-[#CBCFCD]"
        >
          <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
          <span>Room activity and chat messages are saved.</span>
        </div>
      )}
    </div>
  );
};
