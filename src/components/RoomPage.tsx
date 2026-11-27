import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Lock, Unlock, Users, X } from 'lucide-react';
import { useWatchParty } from '../hooks/useWatchParty';
import { ChatPanel } from './ChatPanel';
import { ControlBar } from './ControlBar';
import { FloatingCameras } from './FloatingCameras';
import { ParticipantsPanel } from './ParticipantsPanel';
import { VideoStage } from './VideoStage';

interface RoomPageProps {
  roomId: string;
  displayName: string;
  participantId: string;
  initialMicOn: boolean;
  initialCamOn: boolean;
  onLeave: () => void;
}

/**
 * Persistent audio sink for remote participants' voice call tracks.
 * Mounted at the room level so minimizing or hiding FloatingCameras never interrupts voice audio.
 * Intentionally excludes any speaker/remote-audio mute controls.
 */
const RemoteVoiceAudioSink: React.FC<{ stream: MediaStream }> = ({ stream }) => {
  const audioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.srcObject = stream;
    el.play().catch(() => {});
  }, [stream]);

  return <audio ref={audioRef} autoPlay playsInline className="hidden" />;
};

export const RoomPage: React.FC<RoomPageProps> = ({
  roomId,
  displayName,
  participantId,
  initialMicOn,
  initialCamOn,
  onLeave,
}) => {
  const [isChatOpen, setIsChatOpen] = useState(false);
  const [showParticipants, setShowParticipants] = useState(false);
  const [showSourceInput, setShowSourceInput] = useState(false);
  const [copied, setCopied] = useState(false);

  const [localFileUrl, setLocalFileUrl] = useState<string | null>(null);
  const [localFileName, setLocalFileName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const {
    socketId,
    joinError,
    roomState,
    clockOffsetMs,
    unreadCount,
    isHost,
    canControl,
    micOn,
    camOn,
    quality,
    mediaNotice,
    clearMediaNotice,
    localCamStream,
    localCinemaStream,
    remoteCamStreams,
    remoteCinemaStream,
    toggleMic,
    toggleCam,
    setQuality,
    startScreenShare,
    startLocalFileBroadcast,
    stopCinemaStream,
    setMediaSource,
    emitPlaybackUpdate,
    emitPlaybackHeartbeat,
    toggleGuestControl,
    sendChatMessage,
    leaveRoom,
  } = useWatchParty({
    roomId,
    displayName,
    participantId,
    initialMicOn,
    initialCamOn,
    isChatOpen,
  });

  useEffect(() => {
    return () => {
      if (localFileUrl) {
        URL.revokeObjectURL(localFileUrl);
      }
    };
  }, [localFileUrl]);

  const handleCopyInvite = useCallback(async () => {
    const inviteUrl = `${window.location.origin}/room/${roomId}`;
    try {
      await navigator.clipboard.writeText(inviteUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = inviteUrl;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        document.execCommand('copy');
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      } catch {
        // ignore
      }
      document.body.removeChild(textarea);
    }
  }, [roomId]);

  const handleChooseFileClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (localFileUrl) {
      URL.revokeObjectURL(localFileUrl);
    }
    const objUrl = URL.createObjectURL(file);
    setLocalFileUrl(objUrl);
    setLocalFileName(file.name);
    setMediaSource({
      type: 'webrtc-file',
      title: file.name,
    });
  };

  const handleScreenShareClick = () => {
    if (
      roomState?.mediaSource.type === 'webrtc-screen' &&
      roomState.mediaSource.presenterId === socketId
    ) {
      stopCinemaStream(true);
    } else {
      if (localFileUrl) {
        URL.revokeObjectURL(localFileUrl);
        setLocalFileUrl(null);
        setLocalFileName(null);
      }
      startScreenShare();
    }
  };

  const handleStopCinema = () => {
    if (localFileUrl) {
      URL.revokeObjectURL(localFileUrl);
      setLocalFileUrl(null);
      setLocalFileName(null);
    }
    stopCinemaStream(true);
  };

  const handleLeave = () => {
    leaveRoom();
    onLeave();
  };

  if (joinError) {
    return (
      <div className="h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col justify-between p-5 sm:p-8">
        <header className="w-full max-w-4xl mx-auto flex items-center justify-between">
          <span className="font-display text-xs sm:text-sm font-extrabold uppercase tracking-[0.12em] text-[#0D0D0D]">
            ZARKO STUDIO
          </span>
          <span className="font-hindi text-xs text-[#0D0D0D]/65">ज़ारको स्टूडियो</span>
        </header>

        <main className="w-full max-w-md mx-auto my-auto text-center">
          <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-7 sm:p-8 text-[#CBCFCD]">
            <h1 className="font-display text-xl sm:text-2xl font-extrabold uppercase tracking-tight">
              {joinError === 'Room not found.' ? 'ROOM NOT FOUND' : 'UNABLE TO JOIN'}
            </h1>
            <p className="mt-3 text-sm font-light text-[#CBCFCD]/80">
              {joinError}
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

        <footer className="text-center font-hindi text-xs text-[#0D0D0D]/55">
          ज़ारको स्टूडियो
        </footer>
      </div>
    );
  }

  const isScreenSharing =
    roomState?.mediaSource.type === 'webrtc-screen' &&
    roomState.mediaSource.presenterId === socketId;

  const participants = roomState?.participants || [];

  return (
    <div className="h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col p-2.5 sm:p-4 gap-2.5 sm:gap-3.5 overflow-hidden">
      {/* Hidden File Input for Choose File */}
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Persistent Remote Voice Audio Sinks */}
      {Object.entries(remoteCamStreams).map(([peerId, stream]) => (
        <RemoteVoiceAudioSink key={peerId} stream={stream} />
      ))}

      {/* Top Matte Room Header */}
      <header className="z-30 w-full px-1 sm:px-2 py-0.5 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 sm:gap-4 min-w-0">
          <span className="font-display text-xs sm:text-sm font-extrabold uppercase tracking-[0.1em] text-[#0D0D0D] whitespace-nowrap shrink-0">
            ZARKO STUDIO
          </span>
          <span className="hidden sm:inline text-[#0D0D0D]/30" aria-hidden="true">
            /
          </span>
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <span className="text-xs font-mono-tabular font-medium text-[#0D0D0D]/80 truncate">
              {roomId}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isHost && (
            <button
              type="button"
              onClick={() => toggleGuestControl(!roomState?.guestsCanControl)}
              title="Allow or disallow guests to control playback"
              className="hidden md:inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-transparent hover:bg-[#0D0D0D]/5 border border-[#0D0D0D]/35 text-xs font-medium text-[#0D0D0D] transition-colors whitespace-nowrap shrink-0"
            >
              {roomState?.guestsCanControl ? (
                <>
                  <Unlock className="w-3.5 h-3.5" />
                  <span>Guests Can Control</span>
                </>
              ) : (
                <>
                  <Lock className="w-3.5 h-3.5" />
                  <span>Host Control Only</span>
                </>
              )}
            </button>
          )}

          <button
            type="button"
            onClick={handleCopyInvite}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full glossy-black-btn text-xs font-medium text-[#CBCFCD] transition-all duration-150 whitespace-nowrap shrink-0 min-h-[38px]"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-[#F2644E]" /> : <Copy className="w-3.5 h-3.5" />}
            <span className="hidden sm:inline">{copied ? 'Link copied' : 'Copy Invite Link'}</span>
            <span className="sm:hidden">{copied ? 'Link copied' : 'Invite'}</span>
          </button>

          <button
            type="button"
            onClick={() => setShowParticipants(true)}
            aria-label="Participants and room settings"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full bg-transparent hover:bg-[#0D0D0D]/5 border border-[#0D0D0D]/35 text-xs font-medium text-[#0D0D0D] transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
          >
            <Users className="w-3.5 h-3.5" />
            <span className="font-mono-tabular">{participants.length || 1}</span>
          </button>
        </div>
      </header>

      {/* Media / Permission Notice Banner */}
      {(mediaNotice || joinError) && (
        <div className="z-30 rounded-full glossy-surface border border-[#CBCFCD]/20 px-4 py-2 flex items-center justify-between gap-3 text-xs text-[#CBCFCD] shrink-0">
          <div className="flex items-center gap-2">
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <span>{joinError || mediaNotice}</span>
          </div>
          {mediaNotice && (
            <button
              type="button"
              onClick={clearMediaNotice}
              aria-label="Dismiss notice"
              className="p-1 rounded-full hover:bg-[#CBCFCD]/15"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Center Stage + Floating Cameras + Side Chat */}
      <div className="relative flex-1 min-h-0 flex gap-2.5 sm:gap-3.5 overflow-hidden">
        <main className="relative flex-1 min-w-0 min-h-0 flex flex-col">
          <VideoStage
            mediaSource={roomState?.mediaSource || { type: 'none' }}
            playback={
              roomState?.playback || {
                isPlaying: false,
                position: 0,
                playbackRate: 1,
                updatedAt: Date.now(),
              }
            }
            clockOffsetMs={clockOffsetMs}
            isHost={isHost}
            canControl={canControl}
            socketId={socketId}
            localFileUrl={localFileUrl}
            localFileName={localFileName}
            localCinemaStream={localCinemaStream}
            remoteCinemaStream={remoteCinemaStream}
            showSourceInput={showSourceInput}
            onCloseSourceInput={() => setShowSourceInput(false)}
            onSetMediaSource={setMediaSource}
            onPlaybackUpdate={emitPlaybackUpdate}
            onPlaybackHeartbeat={emitPlaybackHeartbeat}
            onChooseFileClick={handleChooseFileClick}
            onStartScreenShare={handleScreenShareClick}
            onStopCinemaStream={handleStopCinema}
            onLocalFileStreamReady={startLocalFileBroadcast}
          />

          <FloatingCameras
            participants={participants}
            socketId={socketId}
            localCamStream={localCamStream}
            remoteCamStreams={remoteCamStreams}
          />
        </main>

        <ChatPanel
          isOpen={isChatOpen}
          messages={roomState?.messages || []}
          socketId={socketId}
          onSendMessage={sendChatMessage}
          onClose={() => setIsChatOpen(false)}
        />
      </div>

      {/* Bottom Glossy Control Bar */}
      <ControlBar
        micOn={micOn}
        camOn={camOn}
        isScreenSharing={isScreenSharing}
        canControl={canControl}
        quality={quality}
        isChatOpen={isChatOpen}
        unreadCount={unreadCount}
        onToggleMic={toggleMic}
        onToggleCam={toggleCam}
        onScreenShareClick={handleScreenShareClick}
        onChooseFileClick={handleChooseFileClick}
        onToggleSourceInput={() => setShowSourceInput((s) => !s)}
        onChangeQuality={setQuality}
        onToggleChat={() => setIsChatOpen((o) => !o)}
        onLeaveRoom={handleLeave}
      />

      {/* Participants Modal / Drawer */}
      <ParticipantsPanel
        isOpen={showParticipants}
        roomId={roomId}
        participants={participants}
        socketId={socketId}
        isHost={isHost}
        guestsCanControl={Boolean(roomState?.guestsCanControl)}
        copied={copied}
        onCopyInvite={handleCopyInvite}
        onToggleGuestControl={toggleGuestControl}
        onClose={() => setShowParticipants(false)}
      />
    </div>
  );
};
