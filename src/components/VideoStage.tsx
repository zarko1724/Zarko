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
  clockOffsetReliable: boolean;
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

type WebkitFullscreenElement = HTMLElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

type OrientationWithLock = ScreenOrientation & {
  lock?: (orientation: string) => Promise<void>;
};

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5];
const DRIFT_CHECK_INTERVAL_MS = 5000;
const DRIFT_TOLERANCE_SEC = 3.0;
const DRIFT_COOLDOWN_MS = 5000;
const BUFFER_STALL_THRESHOLD_MS = 2200;
const BUFFER_COOLDOWN_MS = 8000;
const CONTROLS_AUTOHIDE_MS = 3000;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function getExpectedTime(
  playback: PlaybackState,
  serverClockOffsetMs: number,
  clockOffsetReliable: boolean
): number {
  if (!playback.isPlaying) return playback.currentTime;
  if (!clockOffsetReliable) return playback.currentTime;
  const serverNow = Date.now() + serverClockOffsetMs;
  const elapsedSec = Math.max(0, (serverNow - playback.updatedAt) / 1000);
  return Math.max(0, playback.currentTime + elapsedSec * playback.playbackRate);
}

function getNativeFullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement || doc.webkitFullscreenElement || null;
}

async function lockLandscapeOrientation(): Promise<void> {
  try {
    const orientation = window.screen?.orientation as OrientationWithLock | undefined;
    if (orientation && typeof orientation.lock === 'function') {
      await orientation.lock('landscape');
    }
  } catch {
    // Ignore unsupported devices/browsers (desktop, iOS Safari, etc.)
  }
}

function unlockOrientation(): void {
  try {
    const orientation = window.screen?.orientation;
    if (orientation && typeof orientation.unlock === 'function') {
      orientation.unlock();
    }
  } catch {
    // Ignore unsupported browsers
  }
}

export const VideoStage: React.FC<VideoStageProps> = ({
  participantId,
  isHost,
  participants,
  playback,
  serverClockOffsetMs,
  clockOffsetReliable,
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

  // Sync & anti-echo refs (never trigger re-renders)
  const isApplyingRemoteRef = useRef(false);
  const remoteApplyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isDraggingSeekRef = useRef(false);
  const isVideoSeekingRef = useRef(false);
  const lastRemoteOrCorrectionAtRef = useRef(0);
  const lastAppliedActionIdRef = useRef<string | null>(null);
  const lastAppliedSeqRef = useRef<number>(0);
  const lastAppliedUpdatedAtRef = useRef<number>(0);

  // Buffering refs
  const bufferWaitTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isLocalBufferingRef = useRef(false);
  const lastBufferEventAtRef = useRef(0);
  const resumedForPauseActionIdRef = useRef<string | null>(null);

  // Latest prop refs for stable drift-check interval
  const playbackRef = useRef(playback);
  const serverClockOffsetMsRef = useRef(serverClockOffsetMs);
  const clockOffsetReliableRef = useRef(clockOffsetReliable);
  const isPartnerBufferingRef = useRef(false);

  // Tap / Fullscreen controls refs
  const lastTapTimeRef = useRef(0);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const controlsAutoHideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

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
  const [fullscreenControlsVisible, setFullscreenControlsVisible] = useState(true);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;
  const partnerBuffering = participants.find(
    (p) => p.id !== participantId && Boolean(p.fileInfo?.buffering)
  );

  playbackRef.current = playback;
  serverClockOffsetMsRef.current = serverClockOffsetMs;
  clockOffsetReliableRef.current = clockOffsetReliable;
  isPartnerBufferingRef.current = Boolean(partnerBuffering);

  useEffect(() => {
    onFullscreenChange(isFullscreen);
    if (isFullscreen) {
      setFullscreenControlsVisible(true);
    } else {
      unlockOrientation();
    }
  }, [isFullscreen, onFullscreenChange]);

  // Listen to native fullscreen changes (including Esc and mobile system back gesture)
  useEffect(() => {
    const handleFsChange = () => {
      const active = Boolean(getNativeFullscreenElement());
      setIsNativeFullscreen(active);
      if (!active) {
        setIsPseudoFullscreen(false);
        unlockOrientation();
      }
    };
    document.addEventListener('fullscreenchange', handleFsChange);
    document.addEventListener('webkitfullscreenchange', handleFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFsChange);
      document.removeEventListener('webkitfullscreenchange', handleFsChange);
    };
  }, []);

  useEffect(() => {
    return () => {
      if (selectedFile?.url) {
        URL.revokeObjectURL(selectedFile.url);
      }
      if (remoteApplyTimerRef.current) clearTimeout(remoteApplyTimerRef.current);
      if (bufferWaitTimerRef.current) clearTimeout(bufferWaitTimerRef.current);
      if (singleTapTimerRef.current) clearTimeout(singleTapTimerRef.current);
      if (controlsAutoHideTimerRef.current) clearTimeout(controlsAutoHideTimerRef.current);
      unlockOrientation();
    };
  }, [selectedFile]);

  // 3-second auto-hide for custom controls in fullscreen
  const resetControlsAutoHide = useCallback(() => {
    if (controlsAutoHideTimerRef.current) {
      clearTimeout(controlsAutoHideTimerRef.current);
      controlsAutoHideTimerRef.current = undefined;
    }
    if (!isFullscreen || !fullscreenControlsVisible || isFullscreenChatOpen) {
      return;
    }
    controlsAutoHideTimerRef.current = setTimeout(() => {
      if (!isDraggingSeekRef.current) {
        setFullscreenControlsVisible(false);
      }
    }, CONTROLS_AUTOHIDE_MS);
  }, [isFullscreen, fullscreenControlsVisible, isFullscreenChatOpen]);

  useEffect(() => {
    resetControlsAutoHide();
    return () => {
      if (controlsAutoHideTimerRef.current) {
        clearTimeout(controlsAutoHideTimerRef.current);
      }
    };
  }, [resetControlsAutoHide]);

  const beginRemoteApply = useCallback(() => {
    isApplyingRemoteRef.current = true;
    if (remoteApplyTimerRef.current) clearTimeout(remoteApplyTimerRef.current);
    // Safety net: clear flag after 450ms if a browser event doesn't fire
    remoteApplyTimerRef.current = setTimeout(() => {
      isApplyingRemoteRef.current = false;
    }, 450);
  }, []);

  const finishRemoteApplySoon = useCallback(() => {
    if (!isApplyingRemoteRef.current) return;
    if (remoteApplyTimerRef.current) clearTimeout(remoteApplyTimerRef.current);
    remoteApplyTimerRef.current = setTimeout(() => {
      isApplyingRemoteRef.current = false;
    }, 80);
  }, []);

  const applyRemotePlaybackToVideo = useCallback(
    (pb: PlaybackState, forceSeek: boolean) => {
      const video = videoRef.current;
      if (!video || !localReady) return;

      beginRemoteApply();
      lastRemoteOrCorrectionAtRef.current = Date.now();

      const rawExpected = getExpectedTime(
        pb,
        serverClockOffsetMsRef.current,
        clockOffsetReliableRef.current
      );
      const maxDur =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      const expected = Math.min(maxDur, Math.max(0, rawExpected));

      if (Math.abs(video.playbackRate - pb.playbackRate) > 0.01) {
        video.playbackRate = pb.playbackRate;
      }

      const diff = Math.abs(expected - (video.currentTime || 0));
      if (forceSeek || diff > 1.2) {
        video.currentTime = expected;
        setCurrentTime(expected);
      }

      if (pb.isPlaying && bothReady) {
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
    [beginRemoteApply, bothReady, localReady]
  );

  // Apply ONLY genuine remote playback updates (never echo our own writes or stale updates)
  useEffect(() => {
    if (!localReady) return;

    // Ignore our own writes — user handlers already applied them directly to <video>
    if (playback.updatedById && playback.updatedById === participantId) {
      lastAppliedActionIdRef.current = playback.actionId;
      lastAppliedSeqRef.current = Math.max(lastAppliedSeqRef.current, playback.seq);
      lastAppliedUpdatedAtRef.current = Math.max(
        lastAppliedUpdatedAtRef.current,
        playback.updatedAt
      );
      // Still pause if room isn't ready yet (e.g. partner dropped)
      if (!bothReady && videoRef.current && !videoRef.current.paused) {
        beginRemoteApply();
        videoRef.current.pause();
      }
      return;
    }

    const isSameAction =
      Boolean(playback.actionId) && playback.actionId === lastAppliedActionIdRef.current;
    const isOlderSeq = playback.seq < lastAppliedSeqRef.current;
    const isOlderSameSeq =
      playback.seq === lastAppliedSeqRef.current &&
      playback.action !== 'init' &&
      playback.updatedAt < lastAppliedUpdatedAtRef.current;

    if (isSameAction || isOlderSeq || isOlderSameSeq) {
      if (!bothReady && videoRef.current && !videoRef.current.paused) {
        beginRemoteApply();
        videoRef.current.pause();
      }
      return;
    }

    lastAppliedActionIdRef.current = playback.actionId;
    lastAppliedSeqRef.current = playback.seq;
    lastAppliedUpdatedAtRef.current = playback.updatedAt;

    const forceSeek = playback.action === 'seek' || playback.action === 'buffer-pause';
    applyRemotePlaybackToVideo(playback, forceSeek);
  }, [
    applyRemotePlaybackToVideo,
    beginRemoteApply,
    bothReady,
    localReady,
    participantId,
    playback,
  ]);

  // Gentler 5-second drift correction:
  // - Only while playing & not buffering & not seeking & clock offset is reliable
  // - Only if diff > 3 seconds
  // - Enforces 5-second cooldown after any remote update or correction
  useEffect(() => {
    if (!localReady || !bothReady || !playback.isPlaying) return;

    const timer = setInterval(() => {
      const video = videoRef.current;
      const pb = playbackRef.current;
      if (!video || !pb.isPlaying) return;
      if (!clockOffsetReliableRef.current) return;
      if (
        isApplyingRemoteRef.current ||
        isDraggingSeekRef.current ||
        isVideoSeekingRef.current ||
        isLocalBufferingRef.current ||
        isPartnerBufferingRef.current
      ) {
        return;
      }
      if (Date.now() - lastRemoteOrCorrectionAtRef.current < DRIFT_COOLDOWN_MS) {
        return;
      }

      const rawExpected = getExpectedTime(pb, serverClockOffsetMsRef.current, true);
      const maxDur =
        Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
      const expected = Math.min(maxDur, Math.max(0, rawExpected));
      const diff = Math.abs(expected - (video.currentTime || 0));

      if (diff > DRIFT_TOLERANCE_SEC) {
        beginRemoteApply();
        lastRemoteOrCorrectionAtRef.current = Date.now();
        video.currentTime = expected;
        setCurrentTime(expected);
      }
    }, DRIFT_CHECK_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [beginRemoteApply, bothReady, localReady, playback.isPlaying]);

  // Keep local volume & muted applied
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted, selectedFile]);

  // Single-shot auto-resume after a buffer-pause once all participants finish buffering
  useEffect(() => {
    if (!playback.pausedForBuffer || playback.isPlaying || !bothReady || !localReady) return;
    const anyoneBuffering = participants.some((p) => Boolean(p.fileInfo?.buffering));
    if (anyoneBuffering) return;
    if (resumedForPauseActionIdRef.current === playback.actionId) return;

    const pauserStillHere = participants.some((p) => p.id === playback.updatedById);
    const shouldThisClientResume =
      playback.updatedById === participantId || (!pauserStillHere && isHost);

    if (shouldThisClientResume) {
      resumedForPauseActionIdRef.current = playback.actionId;
      lastBufferEventAtRef.current = Date.now();
      const resumeTime = playback.currentTime;
      if (videoRef.current) {
        beginRemoteApply();
        videoRef.current.play().catch(() => setAutoplayBlocked(true));
      }
      void onEmitPlaybackAction('buffer-resume', {
        isPlaying: true,
        currentTime: resumeTime,
        playbackRate: playback.playbackRate,
        pausedForBuffer: false,
      });
    }
  }, [
    beginRemoteApply,
    bothReady,
    isHost,
    localReady,
    onEmitPlaybackAction,
    participantId,
    participants,
    playback.actionId,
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
    beginRemoteApply();
    lastRemoteOrCorrectionAtRef.current = Date.now();
    lastAppliedActionIdRef.current = playback.actionId;
    lastAppliedSeqRef.current = playback.seq;
    lastAppliedUpdatedAtRef.current = playback.updatedAt;

    const expected = Math.min(
      dur > 0 ? dur : Infinity,
      Math.max(0, getExpectedTime(playback, serverClockOffsetMs, clockOffsetReliable))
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

  // Native <video> event listeners: ONLY update local UI state, NEVER write to Firestore,
  // and ignore events while isApplyingRemoteRef is active
  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || isDraggingSeekRef.current) return;
    setCurrentTime(video.currentTime || 0);
  };

  const handleNativePlay = () => {
    if (isApplyingRemoteRef.current) {
      finishRemoteApplySoon();
    }
  };

  const handleNativePause = () => {
    if (isApplyingRemoteRef.current) {
      finishRemoteApplySoon();
    }
  };

  const handleNativeSeeking = () => {
    isVideoSeekingRef.current = true;
  };

  const handleNativeSeeked = () => {
    isVideoSeekingRef.current = false;
    if (isApplyingRemoteRef.current) {
      finishRemoteApplySoon();
    }
  };

  const handleNativeRateChange = () => {
    if (isApplyingRemoteRef.current) {
      finishRemoteApplySoon();
    }
  };

  // Buffering: pause only if stalled > 2 seconds, with loop-prevention cooldown
  const handleWaiting = () => {
    const video = videoRef.current;
    if (
      !video ||
      !bothReady ||
      !playbackRef.current.isPlaying ||
      isDraggingSeekRef.current ||
      isVideoSeekingRef.current ||
      isApplyingRemoteRef.current ||
      isLocalBufferingRef.current
    ) {
      return;
    }
    if (Date.now() - lastBufferEventAtRef.current < BUFFER_COOLDOWN_MS) {
      return;
    }

    if (bufferWaitTimerRef.current) clearTimeout(bufferWaitTimerRef.current);

    bufferWaitTimerRef.current = setTimeout(() => {
      const currentVideo = videoRef.current;
      const latestPb = playbackRef.current;
      if (
        !currentVideo ||
        currentVideo.readyState >= 3 ||
        !latestPb.isPlaying ||
        isDraggingSeekRef.current ||
        isVideoSeekingRef.current ||
        isApplyingRemoteRef.current
      ) {
        return;
      }
      isLocalBufferingRef.current = true;
      lastBufferEventAtRef.current = Date.now();
      beginRemoteApply();
      currentVideo.pause();
      void onSetBufferingState(true);
      void onEmitPlaybackAction('buffer-pause', {
        isPlaying: false,
        currentTime: currentVideo.currentTime || 0,
        playbackRate: latestPb.playbackRate,
        pausedForBuffer: true,
      });
    }, BUFFER_STALL_THRESHOLD_MS);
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

  // Explicit user actions -> update local video + write to shared Firestore state
  const handlePlayPause = () => {
    if (!bothReady || !localReady) return;
    resetControlsAutoHide();
    const video = videoRef.current;
    const pos = video ? video.currentTime || 0 : currentTime;
    const nextPlaying = !playback.isPlaying;

    if (video) {
      beginRemoteApply();
      if (nextPlaying) {
        video
          .play()
          .then(() => setAutoplayBlocked(false))
          .catch(() => setAutoplayBlocked(true));
      } else {
        video.pause();
      }
    }

    lastRemoteOrCorrectionAtRef.current = Date.now();
    void onEmitPlaybackAction(nextPlaying ? 'play' : 'pause', {
      isPlaying: nextPlaying,
      currentTime: pos,
      playbackRate: playback.playbackRate,
      pausedForBuffer: false,
    });
  };

  const handleSeekCommit = (targetTime: number) => {
    if (!bothReady || !localReady) return;
    resetControlsAutoHide();
    const video = videoRef.current;
    const maxDur = duration > 0 ? duration : Infinity;
    const clamped = Math.min(maxDur, Math.max(0, targetTime));

    if (video) {
      beginRemoteApply();
      video.currentTime = clamped;
    }
    setCurrentTime(clamped);
    setSeekPreviewTime(null);
    isDraggingSeekRef.current = false;
    lastRemoteOrCorrectionAtRef.current = Date.now();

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
    resetControlsAutoHide();
    const video = videoRef.current;
    const pos = video ? video.currentTime || 0 : currentTime;
    if (video) {
      beginRemoteApply();
      video.playbackRate = rate;
    }
    lastRemoteOrCorrectionAtRef.current = Date.now();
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
    applyRemotePlaybackToVideo(playback, true);
    video.play().catch(() => {});
  };

  const toggleFullscreen = useCallback(async () => {
    const el = stageRef.current as WebkitFullscreenElement | null;
    if (!el) return;

    if (isFullscreen) {
      const doc = document as WebkitDocument;
      if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
        await doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
        try {
          await doc.webkitExitFullscreen();
        } catch {
          // ignore
        }
      }
      setIsPseudoFullscreen(false);
      unlockOrientation();
      return;
    }

    if (typeof el.requestFullscreen === 'function') {
      try {
        await el.requestFullscreen();
        void lockLandscapeOrientation();
        return;
      } catch {
        // Fallback to webkit or CSS pseudo-fullscreen
      }
    }

    if (typeof el.webkitRequestFullscreen === 'function') {
      try {
        await el.webkitRequestFullscreen();
        setIsNativeFullscreen(true);
        void lockLandscapeOrientation();
        return;
      } catch {
        // Fallback to CSS pseudo-fullscreen (e.g., iPhone Safari)
      }
    }

    setIsPseudoFullscreen(true);
    void lockLandscapeOrientation();
  }, [isFullscreen]);

  // Single tap toggles custom overlay controls (auto-hide after 3s in fullscreen);
  // Double tap toggles fullscreen on and off.
  const handleViewportTap = (e: React.MouseEvent<HTMLDivElement>) => {
    // Ignore clicks originating on interactive buttons/overlays
    if ((e.target as HTMLElement).closest('button, input, select, aside')) {
      return;
    }
    if (!selectedFile) return;

    const now = Date.now();
    if (now - lastTapTimeRef.current < 280) {
      if (singleTapTimerRef.current) {
        clearTimeout(singleTapTimerRef.current);
        singleTapTimerRef.current = undefined;
      }
      lastTapTimeRef.current = 0;
      void toggleFullscreen();
      return;
    }

    lastTapTimeRef.current = now;
    if (singleTapTimerRef.current) {
      clearTimeout(singleTapTimerRef.current);
    }
    singleTapTimerRef.current = setTimeout(() => {
      singleTapTimerRef.current = undefined;
      if (isFullscreen) {
        setFullscreenControlsVisible((visible) => !visible);
      }
    }, 280);
  };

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
      onMouseMove={isFullscreen ? () => {
        if (!fullscreenControlsVisible) setFullscreenControlsVisible(true);
        resetControlsAutoHide();
      } : undefined}
      className={
        isFullscreen
          ? 'fixed inset-0 z-[9999] w-screen h-[100dvh] bg-black flex flex-col overflow-hidden select-none text-[#CBCFCD]'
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

      {/* Normal-mode Top Readiness & File Bar (hidden in fullscreen) */}
      {!isFullscreen && (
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
          </div>
        </div>
      )}

      {/* Normal-mode File mismatch notice */}
      {!isFullscreen && fileMismatchWarning && (
        <div className="z-20 w-full bg-[#0D0D0D]/90 border-b border-[#F2644E]/40 px-3 sm:px-4 py-1.5 flex items-center gap-2 text-[11px] sm:text-xs text-[#CBCFCD] shrink-0">
          <AlertTriangle className="w-3.5 h-3.5 text-[#F2644E] shrink-0" />
          <span>{fileMismatchWarning}</span>
        </div>
      )}

      {/* Main Screening Viewport (100% black & full height in fullscreen) */}
      <div
        onClick={handleViewportTap}
        className={`relative flex-1 min-h-0 w-full flex items-center justify-center touch-manipulation ${
          isFullscreen ? 'bg-black' : 'bg-[#0D0D0D]'
        }`}
      >
        {selectedFile ? (
          <video
            ref={videoRef}
            src={selectedFile.url}
            playsInline
            controls={false}
            preload="metadata"
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onPlay={handleNativePlay}
            onPause={handleNativePause}
            onSeeking={handleNativeSeeking}
            onSeeked={handleNativeSeeked}
            onRateChange={handleNativeRateChange}
            onWaiting={handleWaiting}
            onCanPlay={handleCanPlayOrPlaying}
            onPlaying={handleCanPlayOrPlaying}
            onError={handleVideoError}
            className="w-full h-full object-contain bg-black cursor-pointer"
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

        {/* Fullscreen Top Overlay Bar (auto-hides after 3s; shows unread badge subtly if hidden) */}
        {isFullscreen && (
          <>
            {fullscreenControlsVisible ? (
              <div
                onClick={(e) => e.stopPropagation()}
                onPointerDown={resetControlsAutoHide}
                className="absolute top-0 inset-x-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.75rem,env(safe-area-inset-top))] pb-6"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {bothReady ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-[#F2644E] shrink-0" />
                  ) : (
                    <Clock className="w-3.5 h-3.5 text-[#CBCFCD]/70 shrink-0" />
                  )}
                  <span className="text-xs font-medium text-[#CBCFCD] truncate">
                    {readinessLabel}
                  </span>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      resetControlsAutoHide();
                      onToggleFullscreenChat();
                    }}
                    className="relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] transition-colors"
                  >
                    <MessageSquare className="w-3.5 h-3.5" />
                    <span>Chat</span>
                    {unreadCount > 0 && (
                      <span className="min-w-[18px] h-[18px] px-1 rounded-full coral-glow-dot text-[10px] font-mono-tabular font-semibold text-[#0D0D0D] flex items-center justify-center">
                        {unreadCount > 99 ? '99+' : unreadCount}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => void toggleFullscreen()}
                    aria-label="Exit fullscreen"
                    className="w-8 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 flex items-center justify-center text-[#CBCFCD] transition-colors"
                  >
                    <Minimize className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : (
              unreadCount > 0 &&
              !isFullscreenChatOpen && (
                <button
                  type="button"
                  onClick={() => {
                    setFullscreenControlsVisible(true);
                    onToggleFullscreenChat();
                  }}
                  aria-label="Open unread chat messages"
                  className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] z-30 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0D0D0D]/80 border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] shadow-lg"
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  <span className="min-w-[18px] h-[18px] px-1 rounded-full coral-glow-dot text-[10px] font-mono-tabular font-semibold text-[#0D0D0D] flex items-center justify-center">
                    {unreadCount > 99 ? '99+' : unreadCount}
                  </span>
                </button>
              )
            )}
          </>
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
            className="absolute top-[max(0.75rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#2A2D2C]/95 border border-[#CBCFCD]/25 text-xs text-[#CBCFCD] shadow-lg backdrop-blur-sm whitespace-nowrap"
          >
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <span>{partnerToast}</span>
          </button>
        )}

        {/* Collapsible Chat Overlay inside Fullscreen Mode */}
        {isFullscreen && isFullscreenChatOpen && (
          <div className="absolute inset-y-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] left-[max(0.75rem,env(safe-area-inset-left))] sm:left-auto z-40 flex justify-end pointer-events-none pb-[env(safe-area-inset-bottom)]">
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

        {/* Fullscreen Auto-Hiding Bottom Transport Controls */}
        {isFullscreen && fullscreenControlsVisible && (
          <div
            onClick={(e) => e.stopPropagation()}
            onPointerDown={resetControlsAutoHide}
            className="absolute bottom-0 inset-x-0 z-30 w-full bg-gradient-to-t from-black/90 via-black/65 to-transparent pt-8 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] flex flex-col gap-1.5"
          >
            <div className="flex items-center gap-2.5">
              <span className="text-[11px] font-mono-tabular text-[#CBCFCD]/90 whitespace-nowrap shrink-0">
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
                  resetControlsAutoHide();
                }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  if (isDraggingSeekRef.current) {
                    setSeekPreviewTime(val);
                  } else {
                    handleSeekCommit(val);
                  }
                }}
                onPointerUp={(e) => {
                  if (!isDraggingSeekRef.current) return;
                  const val = Number((e.target as HTMLInputElement).value);
                  handleSeekCommit(val);
                }}
                onPointerCancel={(e) => {
                  if (!isDraggingSeekRef.current) return;
                  const val = Number((e.target as HTMLInputElement).value);
                  handleSeekCommit(val);
                }}
                aria-label="Seek video"
                className={`zarko-range flex-1 min-w-[80px] ${
                  !bothReady || !localReady || duration <= 0 ? 'opacity-40 cursor-not-allowed' : ''
                }`}
              />
              <span className="text-[11px] font-mono-tabular text-[#CBCFCD]/70 whitespace-nowrap shrink-0">
                {formatTime(duration)}
              </span>
            </div>

            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={handlePlayPause}
                  disabled={!bothReady || !localReady}
                  aria-label={playback.isPlaying ? 'Pause' : 'Play'}
                  className={`w-9 h-9 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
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
                  className={`px-2.5 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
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
                  className={`px-2.5 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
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
                  className={`px-2.5 h-8 rounded-full bg-[#0D0D0D]/85 border border-[#CBCFCD]/25 text-[11px] font-mono-tabular text-[#CBCFCD] focus:outline-none shrink-0 ${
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

              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    resetControlsAutoHide();
                    setMuted((m) => !m);
                  }}
                  aria-label={muted ? 'Unmute' : 'Mute'}
                  className="w-8 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0"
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
                    resetControlsAutoHide();
                    const next = Number(e.target.value);
                    setVolume(next);
                    if (next > 0 && muted) setMuted(false);
                  }}
                  aria-label="Volume"
                  className="zarko-range hidden sm:block w-16 md:w-20"
                />

                <button
                  type="button"
                  onClick={() => void toggleFullscreen()}
                  aria-label="Exit fullscreen"
                  className="w-8 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0"
                >
                  <Minimize className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Normal-mode Synced Cinema Transport Bar (hidden in fullscreen) */}
      {!isFullscreen && (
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
                if (isDraggingSeekRef.current) {
                  setSeekPreviewTime(val);
                } else {
                  handleSeekCommit(val);
                }
              }}
              onPointerUp={(e) => {
                if (!isDraggingSeekRef.current) return;
                const val = Number((e.target as HTMLInputElement).value);
                handleSeekCommit(val);
              }}
              onPointerCancel={(e) => {
                if (!isDraggingSeekRef.current) return;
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
                onClick={() => void toggleFullscreen()}
                aria-label="Fullscreen"
                className="w-8 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0"
              >
                <Maximize className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
