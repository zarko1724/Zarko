import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileVideo,
  FolderOpen,
  Maximize,
  MessageSquare,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  ChatMessage,
  Participant,
  ParticipantFileInfo,
  PlaybackAction,
  PlaybackState,
} from '../../shared/types';
import { ChatPanel } from './ChatPanel';

interface VideoStageProps {
  participantId: string;
  isHost: boolean;
  participants: Participant[];
  playback: PlaybackState;
  serverClockOffsetMs: number;
  bothReady: boolean;
  partnerOnline: boolean;
  fileMismatchWarning: string | null;
  partnerToast: string | null;
  messages: ChatMessage[];
  unreadCount: number;
  isFullscreenChatOpen: boolean;
  onFullscreenChange: (isFs: boolean) => void;
  onToggleFullscreenChat: () => void;
  onSendMessage: (text: string) => void;
  onReportLocalFile: (info: ParticipantFileInfo | null) => Promise<void>;
  onSetBufferingState: (buffering: boolean) => Promise<void>;
  onEmitPlaybackAction: (
    action: PlaybackAction,
    payload: {
      isPlaying: boolean;
      currentTime: number;
      playbackRate: number;
      pausedForBuffer?: boolean;
    }
  ) => Promise<void>;
  onDismissToast: () => void;
}

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5];

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function getExpectedTime(playback: PlaybackState, serverClockOffsetMs: number): number {
  if (!playback.isPlaying) return playback.currentTime;
  const serverNow = Date.now() + serverClockOffsetMs;
  const elapsedSec = Math.max(0, (serverNow - playback.updatedAt) / 1000);
  return Math.max(0, playback.currentTime + elapsedSec * playback.playbackRate);
}

export const VideoStage: React.FC<VideoStageProps> = ({
  participantId,
  isHost,
  participants,
  playback,
  serverClockOffsetMs,
  bothReady,
  partnerOnline,
  fileMismatchWarning,
  partnerToast,
  messages,
  unreadCount,
  isFullscreenChatOpen,
  onFullscreenChange,
  onToggleFullscreenChat,
  onSendMessage,
  onReportLocalFile,
  onSetBufferingState,
  onEmitPlaybackAction,
  onDismissToast,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isRemoteUpdateRef = useRef(false);
  const remoteGuardTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isDraggingSeekRef = useRef(false);
  const bufferWaitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isLocalBufferingRef = useRef(false);
  const lastAppliedActionIdRef = useRef<string | null>(null);

  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    size: number;
    url: string;
  } | null>(null);
  const [localReady, setLocalReady] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seekPreviewTime, setSeekPreviewTime] = useState<number | null>(null);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;

  useEffect(() => {
    onFullscreenChange(isFullscreen);
  }, [isFullscreen, onFullscreenChange]);

  useEffect(() => {
    const handleFsChange = () => {
      const active = Boolean(document.fullscreenElement);
      setIsNativeFullscreen(active);
      if (!active) {
        setIsPseudoFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    return () => document.removeEventListener('fullscreenchange', handleFsChange);
  }, []);

  useEffect(() => {
    return () => {
      if (selectedFile?.url) {
        URL.revokeObjectURL(selectedFile.url);
      }
      if (remoteGuardTimerRef.current) clearTimeout(remoteGuardTimerRef.current);
      if (bufferWaitTimerRef.current) clearTimeout(bufferWaitTimerRef.current);
    };
  }, [selectedFile]);

  const markRemoteUpdateGuard = useCallback(() => {
    isRemoteUpdateRef.current = true;
    if (remoteGuardTimerRef.current) clearTimeout(remoteGuardTimerRef.current);
    remoteGuardTimerRef.current = setTimeout(() => {
      isRemoteUpdateRef.current = false;
    }, 300);
  }, []);

  const syncVideoToState = useCallback(
    (forceSeek: boolean) => {
      const video = videoRef.current;
      if (!video || !localReady) return;

      markRemoteUpdateGuard();

      const rawExpected = getExpectedTime(playback, serverClockOffsetMs);
      const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      const expected = Math.min(maxDur, Math.max(0, rawExpected));

      if (Math.abs(video.playbackRate - playback.playbackRate) > 0.01) {
        video.playbackRate = playback.playbackRate;
      }

      const diff = Math.abs(expected - (video.currentTime || 0));
      if (forceSeek || diff > 0.9) {
        video.currentTime = expected;
        setCurrentTime(expected);
      }

      if (playback.isPlaying && bothReady) {
        if (video.paused) {
          video
            .play()
            .then(() => {
              setAutoplayBlocked(false);
            })
            .catch(() => {
              setAutoplayBlocked(true);
            });
        } else {
          setAutoplayBlocked(false);
        }
      } else {
        if (!video.paused) {
          video.pause();
        }
        setAutoplayBlocked(false);
      }
    },
    [bothReady, localReady, markRemoteUpdateGuard, playback, serverClockOffsetMs]
  );

  // Apply incoming Firestore playback state changes (guarded against loop)
  useEffect(() => {
    if (!localReady) return;
    const isNewAction = lastAppliedActionIdRef.current !== playback.actionId;
    if (isNewAction) {
      lastAppliedActionIdRef.current = playback.actionId;
    }
    const forceSeek = isNewAction && playback.action === 'seek';
    syncVideoToState(forceSeek);
  }, [
    localReady,
    bothReady,
    playback.actionId,
    playback.isPlaying,
    playback.playbackRate,
    playback.currentTime,
    playback.action,
    syncVideoToState,
  ]);

  // 5-second drift correction interval (only seeks silently if diff > 1.5s)
  useEffect(() => {
    if (!localReady || !bothReady || !playback.isPlaying) return;

    const timer = setInterval(() => {
      const video = videoRef.current;
      if (!video || isRemoteUpdateRef.current || isDraggingSeekRef.current) return;
      const rawExpected = getExpectedTime(playback, serverClockOffsetMs);
      const maxDur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      const expected = Math.min(maxDur, Math.max(0, rawExpected));
      const diff = Math.abs(expected - (video.currentTime || 0));
      if (diff > 1.5) {
        markRemoteUpdateGuard();
        video.currentTime = expected;
        setCurrentTime(expected);
      }
    }, 5000);

    return () => clearInterval(timer);
  }, [bothReady, localReady, markRemoteUpdateGuard, playback, serverClockOffsetMs]);

  // Keep local volume & muted applied
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted, selectedFile]);

  // Auto-resume after buffer pause once nobody is buffering anymore
  useEffect(() => {
    if (!playback.pausedForBuffer || playback.isPlaying || !bothReady || !localReady) return;
    const anyoneBuffering = participants.some((p) => Boolean(p.fileInfo?.buffering));
    if (anyoneBuffering) return;

    const pauserStillHere = participants.some((p) => p.id === playback.updatedById);
    const shouldThisClientResume =
      playback.updatedById === participantId || (!pauserStillHere && isHost);

    if (shouldThisClientResume) {
      onEmitPlaybackAction('buffer-resume', {
        isPlaying: true,
        currentTime: playback.currentTime,
        playbackRate: playback.playbackRate,
        pausedForBuffer: false,
      });
    }
  }, [
    bothReady,
    isHost,
    localReady,
    onEmitPlaybackAction,
    participantId,
    participants,
    playback.currentTime,
    playback.isPlaying,
    playback.pausedForBuffer,
    playback.playbackRate,
    playback.updatedById,
  ]);

  const handleChooseFileClick = () => {
    fileInputRef.current?.click();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    if (selectedFile?.url) {
      URL.revokeObjectURL(selectedFile.url);
    }

    const objUrl = URL.createObjectURL(file);
    setSelectedFile({ name: file.name, size: file.size, url: objUrl });
    setLocalReady(false);
    setVideoError(null);
    setAutoplayBlocked(false);
    setDuration(0);
    setCurrentTime(0);
    lastAppliedActionIdRef.current = null;
  };

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video || !selectedFile) return;

    const dur = Number.isFinite(video.duration) ? video.duration : 0;
    setDuration(dur);
    setLocalReady(true);
    setVideoError(null);

    void onReportLocalFile({
      name: selectedFile.name,
      size: selectedFile.size,
      duration: dur,
      ready: true,
      buffering: false,
    });

    // Late joiner / reconnect immediate sync
    markRemoteUpdateGuard();
    const expected = Math.min(
      dur > 0 ? dur : Infinity,
      Math.max(0, getExpectedTime(playback, serverClockOffsetMs))
    );
    video.currentTime = expected;
    video.playbackRate = playback.playbackRate;
    setCurrentTime(expected);

    if (playback.isPlaying && bothReady) {
      video
        .play()
        .then(() => setAutoplayBlocked(false))
        .catch(() => setAutoplayBlocked(true));
    } else {
      video.pause();
    }
  };

  const handleVideoError = () => {
    setLocalReady(false);
    setVideoError(
      'This browser could not play this movie file or codec. Try an MP4 (H.264/AAC) or WebM file.'
    );
    void onReportLocalFile(null);
  };

  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || isDraggingSeekRef.current) return;
    setCurrentTime(video.currentTime || 0);
  };

  const handleWaiting = () => {
    const video = videoRef.current;
    if (!video || !bothReady || !playback.isPlaying || isDraggingSeekRef.current) return;
    if (bufferWaitTimerRef.current) clearTimeout(bufferWaitTimerRef.current);

    bufferWaitTimerRef.current = setTimeout(() => {
      if (!videoRef.current || videoRef.current.readyState >= 3 || !playback.isPlaying) return;
      isLocalBufferingRef.current = true;
      void onSetBufferingState(true);
      void onEmitPlaybackAction('buffer-pause', {
        isPlaying: false,
        currentTime: videoRef.current.currentTime || 0,
        playbackRate: playback.playbackRate,
        pausedForBuffer: true,
      });
    }, 450);
  };

  const handleCanPlayOrPlaying = () => {
    if (bufferWaitTimerRef.current) {
      clearTimeout(bufferWaitTimerRef.current);
      bufferWaitTimerRef.current = undefined;
    }
    if (isLocalBufferingRef.current) {
      isLocalBufferingRef.current = false;
      void onSetBufferingState(false);
    }
  };

  const handlePlayPause = () => {
    if (!bothReady || !localReady) return;
    const video = videoRef.current;
    const pos = video ? video.currentTime || 0 : currentTime;
    const nextPlaying = !playback.isPlaying;

    // Unlock mobile playback directly inside user gesture
    if (video) {
      markRemoteUpdateGuard();
      if (nextPlaying) {
        video
          .play()
          .then(() => setAutoplayBlocked(false))
          .catch(() => setAutoplayBlocked(true));
      } else {
        video.pause();
      }
    }

    void onEmitPlaybackAction(nextPlaying ? 'play' : 'pause', {
      isPlaying: nextPlaying,
      currentTime: pos,
      playbackRate: playback.playbackRate,
      pausedForBuffer: false,
    });
  };

  const handleSeekCommit = (targetTime: number) => {
    if (!bothReady || !localReady) return;
    const video = videoRef.current;
    const maxDur = duration > 0 ? duration : Infinity;
    const clamped = Math.min(maxDur, Math.max(0, targetTime));

    if (video) {
      markRemoteUpdateGuard();
      video.currentTime = clamped;
    }
    setCurrentTime(clamped);
    setSeekPreviewTime(null);
    isDraggingSeekRef.current = false;

    void onEmitPlaybackAction('seek', {
      isPlaying: playback.isPlaying,
      currentTime: clamped,
      playbackRate: playback.playbackRate,
      pausedForBuffer: false,
    });
  };

  const handleSkip = (deltaSec: number) => {
    const baseTime = videoRef.current?.currentTime ?? currentTime;
    handleSeekCommit(baseTime + deltaSec);
  };

  const handleRateChange = (rate: number) => {
    if (!bothReady || !localReady) return;
    const video = videoRef.current;
    const pos = video ? video.currentTime || 0 : currentTime;
    if (video) {
      markRemoteUpdateGuard();
      video.playbackRate = rate;
    }
    void onEmitPlaybackAction('rate', {
      isPlaying: playback.isPlaying,
      currentTime: pos,
      playbackRate: rate,
      pausedForBuffer: playback.pausedForBuffer,
    });
  };

  const handleTapToStart = () => {
    const video = videoRef.current;
    if (!video) return;
    setAutoplayBlocked(false);
    syncVideoToState(true);
    video.play().catch(() => {});
  };

  const toggleFullscreen = async () => {
    const el = stageRef.current;
    if (!el) return;

    if (isFullscreen) {
      if (document.fullscreenElement) {
        await document.exitFullscreen().catch(() => {});
      }
      setIsPseudoFullscreen(false);
      return;
    }

    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        return;
      } catch {
        // Fallback for mobile Safari / unsupported browsers
      }
    }
    setIsPseudoFullscreen(true);
  };

  const partnerBuffering = participants.find(
    (p) => p.id !== participantId && Boolean(p.fileInfo?.buffering)
  );
  const displayedTime = seekPreviewTime !== null ? seekPreviewTime : currentTime;

  let readinessLabel = 'Choose the same movie file to start';
  if (localReady && bothReady) {
    readinessLabel = partnerBuffering
      ? `Waiting for ${partnerBuffering.name} to buffer...`
      : 'Both ready';
  } else if (localReady && !partnerOnline) {
    readinessLabel = 'File ready · Waiting for partner to join';
  } else if (localReady && !bothReady) {
    readinessLabel = 'Waiting for partner to choose file';
  }

  return (
    <div
      ref={stageRef}
      className={
        isPseudoFullscreen
          ? 'fixed inset-0 z-50 w-full h-dvh bg-[#0D0D0D] flex flex-col overflow-hidden select-none text-[#CBCFCD]'
          : 'relative w-full h-full min-h-0 rounded-2xl sm:rounded-3xl glossy-surface border border-[#0D0D0D]/40 flex flex-col overflow-hidden select-none text-[#CBCFCD]'
      }
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="video/*,.mkv,.mp4,.webm,.mov,.m4v,.avi"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Top Readiness & File Bar */}
      <div className="z-20 w-full bg-[#2A2D2C]/95 border-b border-[#CBCFCD]/15 px-3 sm:px-4 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {bothReady ? (
            <CheckCircle2 className="w-3.5 h-3.5 text-[#F2644E] shrink-0" />
          ) : (
            <Clock className="w-3.5 h-3.5 text-[#CBCFCD]/65 shrink-0" />
          )}
          <span className="text-[11px] sm:text-xs font-medium text-[#CBCFCD] truncate">
            {readinessLabel}
          </span>
          {selectedFile && (
            <span className="hidden sm:inline text-[11px] font-light text-[#CBCFCD]/55 truncate max-w-[200px]">
              · {selectedFile.name}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleChooseFileClick}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-[11px] sm:text-xs font-medium text-[#CBCFCD] transition-colors whitespace-nowrap"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>{selectedFile ? 'Change File' : 'Choose Movie File'}</span>
          </button>

          {isFullscreen && (
            <button
              type="button"
              onClick={onToggleFullscreenChat}
              className="relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-[11px] sm:text-xs font-medium text-[#CBCFCD] transition-colors"
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Chat</span>
              {unreadCount > 0 && (
                <span className="min-w-[18px] h-[18px] px-1 rounded-full coral-glow-dot text-[10px] font-mono-tabular font-semibold text-[#0D0D0D] flex items-center justify-center">
                  {unreadCount > 99 ? '99+' : unreadCount}
                </span>
              )}
            </button>
          )}
        </div>
      </div>

      {/* File mismatch notice */}
      {fileMismatchWarning && (
        <div className="z-20 w-full bg-[#0D0D0D]/90 border-b border-[#F2644E]/40 px-3 sm:px-4 py-1.5 flex items-center gap-2 text-[11px] sm:text-xs text-[#CBCFCD] shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 text-[#F2644E] shrink-0" />
          <span>{fileMismatchWarning}</span>
        </div>
      )}

      {/* Main Screening Viewport */}
      <div className="relative flex-1 min-h-0 w-full flex items-center justify-center bg-[#0D0D0D]">
        {selectedFile ? (
          <video
            ref={videoRef}
            src={selectedFile.url}
            playsInline
            controls={false}
            preload="metadata"
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onWaiting={handleWaiting}
            onCanPlay={handleCanPlayOrPlaying}
            onPlaying={handleCanPlayOrPlaying}
            onError={handleVideoError}
            onClick={bothReady && localReady ? handlePlayPause : undefined}
            className={`w-full h-full object-contain bg-[#0D0D0D] ${
              bothReady && localReady ? 'cursor-pointer' : 'cursor-default'
            }`}
          />
        ) : (
          <div className="w-full max-w-md mx-auto px-5 py-6 text-center">
            <div className="rounded-3xl bg-[#2A2D2C]/90 border border-[#CBCFCD]/15 p-5 sm:p-8 shadow-2xl">
              <div className="w-11 h-11 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 flex items-center justify-center mx-auto mb-3.5">
                <FileVideo className="w-5 h-5 text-[#F2644E]" />
              </div>
              <h2 className="font-display text-base sm:text-xl font-bold uppercase tracking-tight text-[#CBCFCD]">
                PICK YOUR MOVIE FILE
              </h2>
              <p className="mt-2 text-xs sm:text-sm font-light text-[#CBCFCD]/75 leading-relaxed">
                Select the same local video file on both devices. Nothing is uploaded — playback stays in sync automatically.
              </p>
              <div className="mt-5 flex flex-col items-center">
                <button
                  type="button"
                  onClick={handleChooseFileClick}
                  className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-full glossy-black-btn border border-[#CBCFCD]/20 text-xs sm:text-sm font-medium text-[#CBCFCD] transition-all hover:scale-[1.01] min-h-[44px]"
                >
                  <FolderOpen className="w-4 h-4" />
                  <span>Choose Movie File</span>
                </button>
                <span className="mt-2 h-[2px] w-16 rounded-full coral-glow-strip" aria-hidden="true" />
              </div>
            </div>
          </div>
        )}

        {/* Codec / File Error State */}
        {videoError && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-4 bg-[#0D0D0D]/85">
            <div className="max-w-sm rounded-2xl bg-[#2A2D2C] border border-[#F2644E]/45 p-5 text-center">
              <AlertTriangle className="w-6 h-6 text-[#F2644E] mx-auto mb-2" />
              <p className="text-xs sm:text-sm text-[#CBCFCD] leading-relaxed">{videoError}</p>
              <button
                type="button"
                onClick={handleChooseFileClick}
                className="mt-4 px-5 py-2.5 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD]"
              >
                Choose Another File
              </button>
            </div>
          </div>
        )}

        {/* Mobile Autoplay Tap-to-Start Overlay */}
        {autoplayBlocked && localReady && bothReady && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0D0D0D]/75">
            <button
              type="button"
              onClick={handleTapToStart}
              className="inline-flex items-center gap-2.5 px-6 py-3.5 rounded-full glossy-black-btn border border-[#CBCFCD]/25 text-sm font-medium text-[#CBCFCD] shadow-xl transition-transform hover:scale-[1.02]"
            >
              <Play className="w-4 h-4 text-[#F2644E]" />
              <span>Tap to start</span>
            </button>
          </div>
        )}

        {/* Remote Action Toast */}
        {partnerToast && (
          <button
            type="button"
            onClick={onDismissToast}
            className="absolute top-3 left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#2A2D2C]/95 border border-[#CBCFCD]/25 text-xs text-[#CBCFCD] shadow-lg backdrop-blur-sm whitespace-nowrap"
          >
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <span>{partnerToast}</span>
          </button>
        )}

        {/* Collapsible Chat Overlay inside Fullscreen Mode */}
        {isFullscreen && isFullscreenChatOpen && (
          <div className="absolute inset-y-3 right-3 left-3 sm:left-auto z-30 flex justify-end pointer-events-none">
            <div className="pointer-events-auto h-full w-full sm:w-auto">
              <ChatPanel
                variant="fullscreen-overlay"
                messages={messages}
                selfId={participantId}
                onSendMessage={onSendMessage}
                onClose={onToggleFullscreenChat}
              />
            </div>
          </div>
        )}
      </div>

      {/* Synced Cinema Transport Bar */}
      <div className="z-20 w-full bg-[#2A2D2C]/95 border-t border-[#CBCFCD]/15 px-2.5 sm:px-4 py-2 flex flex-col gap-1.5 shrink-0">
        {/* Progress Bar */}
        <div className="flex items-center gap-2.5">
          <span className="text-[11px] font-mono-tabular text-[#CBCFCD]/85 whitespace-nowrap shrink-0">
            {formatTime(displayedTime)}
          </span>
          <input
            type="range"
            min={0}
            max={duration > 0 ? duration : 100}
            step={0.5}
            value={Math.min(displayedTime, duration > 0 ? duration : 100)}
            disabled={!bothReady || !localReady || duration <= 0}
            onPointerDown={() => {
              isDraggingSeekRef.current = true;
            }}
            onChange={(e) => {
              const val = Number(e.target.value);
              isDraggingSeekRef.current = true;
              setSeekPreviewTime(val);
            }}
            onPointerUp={(e) => {
              const val = Number((e.target as HTMLInputElement).value);
              handleSeekCommit(val);
            }}
            onKeyUp={(e) => {
              const val = Number((e.target as HTMLInputElement).value);
              handleSeekCommit(val);
            }}
            aria-label="Seek video"
            className={`zarko-range flex-1 min-w-[80px] ${
              !bothReady || !localReady || duration <= 0 ? 'opacity-40 cursor-not-allowed' : ''
            }`}
          />
          <span className="text-[11px] font-mono-tabular text-[#CBCFCD]/65 whitespace-nowrap shrink-0">
            {formatTime(duration)}
          </span>
        </div>

        {/* Transport Action Buttons */}
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 sm:gap-2">
            <button
              type="button"
              onClick={handlePlayPause}
              disabled={!bothReady || !localReady}
              aria-label={playback.isPlaying ? 'Pause' : 'Play'}
              className={`w-9 h-9 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
                !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
              }`}
            >
              {playback.isPlaying ? (
                <Pause className="w-4 h-4" />
              ) : (
                <Play className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => handleSkip(-10)}
              disabled={!bothReady || !localReady}
              aria-label="Back 10 seconds"
              title="-10s"
              className={`px-2.5 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
                !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
              }`}
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>10s</span>
            </button>

            <button
              type="button"
              onClick={() => handleSkip(10)}
              disabled={!bothReady || !localReady}
              aria-label="Forward 10 seconds"
              title="+10s"
              className={`px-2.5 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
                !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
              }`}
            >
              <span>10s</span>
              <RotateCw className="w-3.5 h-3.5" />
            </button>

            <select
              value={playback.playbackRate}
              disabled={!bothReady || !localReady}
              onChange={(e) => handleRateChange(Number(e.target.value))}
              aria-label="Playback speed"
              className={`px-2.5 h-8 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 text-[11px] font-mono-tabular text-[#CBCFCD] focus:outline-none shrink-0 ${
                !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
              }`}
            >
              {SPEED_OPTIONS.map((rate) => (
                <option key={rate} value={rate} className="bg-[#2A2D2C] text-[#CBCFCD]">
                  {rate}x
                </option>
              ))}
            </select>
          </div>

          {/* Local-only Volume & Fullscreen */}
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setMuted((m) => !m)}
              aria-label={muted ? 'Unmute' : 'Mute'}
              className="w-8 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0"
            >
              {muted || volume === 0 ? (
                <VolumeX className="w-3.5 h-3.5 text-[#F2644E]" />
              ) : (
                <Volume2 className="w-3.5 h-3.5" />
              )}
            </button>

            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={muted ? 0 : volume}
              onChange={(e) => {
                const next = Number(e.target.value);
                setVolume(next);
                if (next > 0 && muted) setMuted(false);
              }}
              aria-label="Volume"
              className="zarko-range hidden sm:block w-16 md:w-20"
            />

            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className="w-8 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0"
            >
              {isFullscreen ? (
                <Minimize className="w-3.5 h-3.5" />
              ) : (
                <Maximize className="w-3.5 h-3.5" />
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
