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
  RefreshCw,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  ChatMessage,
  ParticipantFileInfo,
  PlaybackAction,
  PlaybackState,
} from '../../shared/types';
import {
  formatHeightAsQualityLabel,
  getSavedCaptionPreference,
  getSavedQualityPreference,
  resolvePreferredQualityOption,
  saveCaptionPreference,
  saveQualityPreference,
  type QualityOption,
} from '../lib/playerPreferences';
import { ChatPanel } from './ChatPanel';
import { PlayerExtraControls } from './PlayerExtraControls';

interface VideoStageProps {
  participantId: string;
  bothReady: boolean;
  partnerOnline: boolean;
  fileMismatchWarning: string | null;
  partnerToast: string | null;
  playback: PlaybackState | null;
  messages: ChatMessage[];
  unreadCount: number;
  chatError?: string | null;
  isFullscreenChatOpen: boolean;
  onFullscreenChange: (isFs: boolean) => void;
  onToggleFullscreenChat: () => void;
  onSendMessage: (text: string) => Promise<boolean> | void;
  onClearChatError?: () => void;
  onReportLocalFile: (info: ParticipantFileInfo | null) => Promise<void>;
  onEmitPlaybackAction: (
    action: PlaybackAction,
    payload: {
      isPlaying: boolean;
      currentTime: number;
      playbackRate: number;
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
const APPLYING_REMOTE_RESET_MS = 500;
const CONTROLS_AUTOHIDE_MS = 5000;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function clampVideoTime(seconds: number, video: HTMLVideoElement | null): number {
  const maxDur =
    video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
  return Math.min(maxDur, Math.max(0, seconds));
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
    // Ignore unsupported browsers/devices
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

function getSubtitleTracks(video: HTMLVideoElement): TextTrack[] {
  const list = video.textTracks;
  if (!list || list.length === 0) return [];
  const tracks: TextTrack[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const t = list[i];
    if (t && (t.kind === 'subtitles' || t.kind === 'captions' || !t.kind)) {
      tracks.push(t);
    }
  }
  return tracks;
}

export const VideoStage: React.FC<VideoStageProps> = ({
  participantId,
  bothReady,
  partnerOnline,
  fileMismatchWarning,
  partnerToast,
  playback,
  messages,
  unreadCount,
  chatError,
  isFullscreenChatOpen,
  onFullscreenChange,
  onToggleFullscreenChat,
  onSendMessage,
  onClearChatError,
  onReportLocalFile,
  onEmitPlaybackAction,
  onDismissToast,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Strict anti-echo & ordering refs
  const isApplyingRemoteRef = useRef(false);
  const remoteApplyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isDraggingSeekRef = useRef(false);
  const appliedUpdateIdsRef = useRef<Set<string>>(new Set());
  const lastAppliedSeqRef = useRef<number>(0);
  const lastAppliedUpdatedAtRef = useRef<number>(0);

  // Latest prop refs (so effects never re-subscribe or re-run unnecessarily)
  const participantIdRef = useRef(participantId);
  const bothReadyRef = useRef(bothReady);
  const playbackRef = useRef<PlaybackState | null>(playback);
  const partnerToastRef = useRef<string | null>(partnerToast);
  const isFullscreenChatOpenRef = useRef(isFullscreenChatOpen);

  // Local captions & quality state refs
  const isQualityMenuOpenRef = useRef(false);
  const captionsEnabledRef = useRef<boolean>(getSavedCaptionPreference() ?? false);
  const userToggledCaptionsRef = useRef(false);

  // Single timer ref for fullscreen controls auto-hide
  const controlsAutoHideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [selectedFile, setSelectedFile] = useState<{
    name: string;
    size: number;
    url: string;
  } | null>(null);
  const [localReady, setLocalReady] = useState(false);
  const [videoError, setVideoError] = useState<string | null>(null);
  const [localIsPlaying, setLocalIsPlaying] = useState(false);
  const [localRate, setLocalRate] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [seekPreviewTime, setSeekPreviewTime] = useState<number | null>(null);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [isPseudoFullscreen, setIsPseudoFullscreen] = useState(false);
  const [fullscreenControlsVisible, setFullscreenControlsVisible] = useState(true);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);

  // Captions & quality state (purely local, never synced to Firestore)
  const [captionsEnabled, setCaptionsEnabled] = useState<boolean>(
    () => getSavedCaptionPreference() ?? false
  );
  const [captionsAvailable, setCaptionsAvailable] = useState(false);
  const [qualityOptions, setQualityOptions] = useState<QualityOption[]>([]);
  const [selectedQualityId, setSelectedQualityId] = useState<string>('auto');
  const [activeQualityLabel, setActiveQualityLabel] = useState<string | null>(null);
  const [isQualityMenuOpen, setIsQualityMenuOpen] = useState(false);

  const isFullscreen = isNativeFullscreen || isPseudoFullscreen;

  participantIdRef.current = participantId;
  bothReadyRef.current = bothReady;
  playbackRef.current = playback;
  partnerToastRef.current = partnerToast;
  isFullscreenChatOpenRef.current = isFullscreenChatOpen;
  isQualityMenuOpenRef.current = isQualityMenuOpen;
  captionsEnabledRef.current = captionsEnabled;

  // Helper: clear single controls auto-hide timer
  const clearControlsAutoHide = useCallback(() => {
    if (controlsAutoHideTimerRef.current) {
      clearTimeout(controlsAutoHideTimerRef.current);
      controlsAutoHideTimerRef.current = undefined;
    }
  }, []);

  // Helper: schedule a fresh 5-second auto-hide timer (clears any previous timer first)
  const scheduleControlsAutoHide = useCallback(() => {
    clearControlsAutoHide();
    controlsAutoHideTimerRef.current = setTimeout(() => {
      controlsAutoHideTimerRef.current = undefined;
      if (
        isDraggingSeekRef.current ||
        Boolean(partnerToastRef.current) ||
        isFullscreenChatOpenRef.current ||
        isQualityMenuOpenRef.current
      ) {
        scheduleControlsAutoHide();
        return;
      }
      setFullscreenControlsVisible(false);
    }, CONTROLS_AUTOHIDE_MS);
  }, [clearControlsAutoHide]);

  // Reset the 5s timer on any control interaction while in fullscreen
  const notifyControlsInteraction = useCallback(() => {
    if (!isFullscreen) return;
    setFullscreenControlsVisible(true);
    scheduleControlsAutoHide();
  }, [isFullscreen, scheduleControlsAutoHide]);

  useEffect(() => {
    onFullscreenChange(isFullscreen);
    if (isFullscreen) {
      setFullscreenControlsVisible(true);
      scheduleControlsAutoHide();
    } else {
      clearControlsAutoHide();
      unlockOrientation();
    }
  }, [isFullscreen, onFullscreenChange, scheduleControlsAutoHide, clearControlsAutoHide]);

  // Keep controls visible while partner toast, fullscreen chat, or quality menu is active; start 5s countdown once dismissed
  useEffect(() => {
    if (!isFullscreen) return;
    if (partnerToast || isFullscreenChatOpen || isQualityMenuOpen) {
      if (fullscreenControlsVisible) {
        scheduleControlsAutoHide();
      }
    } else if (fullscreenControlsVisible) {
      scheduleControlsAutoHide();
    }
  }, [
    partnerToast,
    isFullscreenChatOpen,
    isQualityMenuOpen,
    isFullscreen,
    fullscreenControlsVisible,
    scheduleControlsAutoHide,
  ]);

  // Listen to native fullscreen changes (Esc / mobile back gesture)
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
    };
  }, [selectedFile]);

  useEffect(() => {
    return () => {
      if (remoteApplyTimerRef.current) clearTimeout(remoteApplyTimerRef.current);
      clearControlsAutoHide();
      const doc = document as WebkitDocument;
      if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
        doc.exitFullscreen().catch(() => {});
      } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
        try {
          void doc.webkitExitFullscreen();
        } catch {
          // ignore
        }
      }
      unlockOrientation();
      onFullscreenChange(false);
    };
  }, [clearControlsAutoHide, onFullscreenChange]);

  // Set isApplyingRemote = true and reset ~500 ms after the last resulting native video event
  const scheduleApplyingRemoteReset = useCallback(() => {
    isApplyingRemoteRef.current = true;
    if (remoteApplyTimerRef.current) {
      clearTimeout(remoteApplyTimerRef.current);
    }
    remoteApplyTimerRef.current = setTimeout(() => {
      remoteApplyTimerRef.current = undefined;
      isApplyingRemoteRef.current = false;
    }, APPLYING_REMOTE_RESET_MS);
  }, []);

  // Pause locally if partner disconnects/unreadies; resume to room playback state once both become ready
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !localReady) return;

    if (!bothReady) {
      if (!video.paused) {
        scheduleApplyingRemoteReset();
        video.pause();
        setLocalIsPlaying(false);
      }
      return;
    }

    const pb = playbackRef.current;
    if (pb && pb.isPlaying && video.paused) {
      scheduleApplyingRemoteReset();
      const delayMs = Date.now() - pb.updatedAt;
      const comp = delayMs > 0 && delayMs < 2000 ? delayMs / 1000 : 0;
      const target = clampVideoTime(pb.currentTime + comp, video);
      video.playbackRate = pb.playbackRate;
      setLocalRate(pb.playbackRate);
      if (Math.abs((video.currentTime || 0) - target) > 0.5) {
        video.currentTime = target;
        setCurrentTime(target);
      }
      video
        .play()
        .then(() => {
          setLocalIsPlaying(true);
          setAutoplayBlocked(false);
        })
        .catch(() => {
          setLocalIsPlaying(false);
          setAutoplayBlocked(true);
        });
    }
  }, [bothReady, localReady, scheduleApplyingRemoteReset]);

  // Apply ONLY genuine remote playback events (no periodic checks, no drift auto-correction)
  useEffect(() => {
    if (!localReady || !playback) return;
    const video = videoRef.current;
    if (!video) return;

    // 1. Never apply our own writes
    if (playback.updatedBy && playback.updatedBy === participantIdRef.current) {
      appliedUpdateIdsRef.current.add(playback.updateId);
      lastAppliedSeqRef.current = Math.max(lastAppliedSeqRef.current, playback.seq);
      lastAppliedUpdatedAtRef.current = Math.max(
        lastAppliedUpdatedAtRef.current,
        playback.updatedAt
      );
      return;
    }

    // 2. Ignore already-applied updateId
    if (playback.updateId && appliedUpdateIdsRef.current.has(playback.updateId)) {
      return;
    }

    // 3. Ignore older updates
    const isOlderSeq = playback.seq < lastAppliedSeqRef.current;
    if (isOlderSeq) {
      return;
    }

    appliedUpdateIdsRef.current.add(playback.updateId);
    lastAppliedSeqRef.current = playback.seq;
    lastAppliedUpdatedAtRef.current = playback.updatedAt;

    scheduleApplyingRemoteReset();

    if (playback.action === 'play') {
      // Elapsed network delay only if < 2 seconds, otherwise no compensation
      const delayMs = Date.now() - playback.updatedAt;
      const compensationSec = delayMs > 0 && delayMs < 2000 ? delayMs / 1000 : 0;
      const targetTime = clampVideoTime(playback.currentTime + compensationSec, video);
      const drift = Math.abs((video.currentTime || 0) - targetTime);

      video.playbackRate = playback.playbackRate;
      setLocalRate(playback.playbackRate);
      if (drift > 0.5) {
        video.currentTime = targetTime;
        setCurrentTime(targetTime);
      }

      if (bothReadyRef.current) {
        video
          .play()
          .then(() => {
            setLocalIsPlaying(true);
            setAutoplayBlocked(false);
          })
          .catch(() => {
            setLocalIsPlaying(false);
            setAutoplayBlocked(true);
          });
      }
    } else if (playback.action === 'pause') {
      const targetTime = clampVideoTime(playback.currentTime, video);
      const drift = Math.abs((video.currentTime || 0) - targetTime);
      video.pause();
      setLocalIsPlaying(false);
      setAutoplayBlocked(false);
      video.playbackRate = playback.playbackRate;
      setLocalRate(playback.playbackRate);
      if (drift > 0.5) {
        video.currentTime = targetTime;
        setCurrentTime(targetTime);
      }
    } else if (playback.action === 'seek') {
      // Set currentTime only if noticeably different and align play/pause state
      const targetTime = clampVideoTime(playback.currentTime, video);
      const drift = Math.abs((video.currentTime || 0) - targetTime);
      video.playbackRate = playback.playbackRate;
      setLocalRate(playback.playbackRate);
      if (drift > 0.3) {
        video.currentTime = targetTime;
        setCurrentTime(targetTime);
      }
      if (playback.isPlaying && bothReadyRef.current && video.paused) {
        video
          .play()
          .then(() => {
            setLocalIsPlaying(true);
            setAutoplayBlocked(false);
          })
          .catch(() => {
            setLocalIsPlaying(false);
            setAutoplayBlocked(true);
          });
      } else if (!playback.isPlaying && !video.paused) {
        video.pause();
        setLocalIsPlaying(false);
      }
    } else if (playback.action === 'rate') {
      video.playbackRate = playback.playbackRate;
      setLocalRate(playback.playbackRate);
    } else if (playback.action === 'init') {
      const targetTime = clampVideoTime(playback.currentTime, video);
      const drift = Math.abs((video.currentTime || 0) - targetTime);
      video.playbackRate = playback.playbackRate;
      setLocalRate(playback.playbackRate);
      if (drift > 0.5) {
        video.currentTime = targetTime;
        setCurrentTime(targetTime);
      }
      if (playback.isPlaying && bothReadyRef.current) {
        video
          .play()
          .then(() => {
            setLocalIsPlaying(true);
            setAutoplayBlocked(false);
          })
          .catch(() => {
            setLocalIsPlaying(false);
            setAutoplayBlocked(true);
          });
      } else {
        video.pause();
        setLocalIsPlaying(false);
      }
    }
  }, [playback, localReady, scheduleApplyingRemoteReset]);

  // Keep local volume & muted applied
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = muted;
  }, [volume, muted, selectedFile]);

  const syncLocalVideoTracksAndQuality = useCallback((video: HTMLVideoElement) => {
    // 1. Embedded subtitle / caption tracks
    const subtitleTracks = getSubtitleTracks(video);
    const hasTracks = subtitleTracks.length > 0;
    setCaptionsAvailable(hasTracks);

    let effectiveEnabled = captionsEnabledRef.current;
    if (!userToggledCaptionsRef.current) {
      const savedCap = getSavedCaptionPreference();
      effectiveEnabled = hasTracks ? (savedCap !== null ? savedCap : true) : false;
      captionsEnabledRef.current = effectiveEnabled;
      setCaptionsEnabled(effectiveEnabled);
    }

    for (const track of subtitleTracks) {
      track.mode = effectiveEnabled ? 'showing' : 'hidden';
    }

    // 2. Actual source resolution rendition (no fabricated bitrate steps)
    if (video.videoHeight > 0) {
      const sourceLabel = formatHeightAsQualityLabel(video.videoHeight);
      const options: QualityOption[] = [
        { id: 'source', label: sourceLabel, height: video.videoHeight },
      ];
      setQualityOptions(options);
      setActiveQualityLabel(sourceLabel);

      const savedQual = getSavedQualityPreference();
      if (savedQual) {
        const match = resolvePreferredQualityOption(options, savedQual);
        setSelectedQualityId(match ? match.id : 'auto');
      } else {
        setSelectedQualityId('auto');
      }
    }
  }, []);

  // Listen for asynchronously populated textTracks on the current local video element
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !selectedFile) return;

    const textTracks = video.textTracks;
    const handleTracksChange = () => {
      syncLocalVideoTracksAndQuality(video);
    };

    textTracks?.addEventListener?.('addtrack', handleTracksChange);
    textTracks?.addEventListener?.('removetrack', handleTracksChange);
    return () => {
      textTracks?.removeEventListener?.('addtrack', handleTracksChange);
      textTracks?.removeEventListener?.('removetrack', handleTracksChange);
    };
  }, [selectedFile, syncLocalVideoTracksAndQuality]);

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

    userToggledCaptionsRef.current = false;
    setCaptionsAvailable(false);
    setQualityOptions([]);
    setSelectedQualityId('auto');
    setActiveQualityLabel(null);
    setIsQualityMenuOpen(false);
    setSelectedFile({ name: file.name, size: file.size, url: URL.createObjectURL(file) });
    setLocalReady(false);
    setLocalIsPlaying(false);
    setVideoError(null);
    setAutoplayBlocked(false);
    setDuration(0);
    setCurrentTime(0);
  };

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    if (!video || !selectedFile) return;

    const dur = Number.isFinite(video.duration) ? video.duration : 0;
    setDuration(dur);
    setLocalReady(true);
    setVideoError(null);
    syncLocalVideoTracksAndQuality(video);

    void onReportLocalFile({
      name: selectedFile.name,
      size: selectedFile.size,
      duration: dur,
      ready: true,
    });

    // One-time initial placement to room state on file load
    const pb = playbackRef.current;
    if (!pb) return;

    scheduleApplyingRemoteReset();
    appliedUpdateIdsRef.current.add(pb.updateId);
    lastAppliedSeqRef.current = Math.max(lastAppliedSeqRef.current, pb.seq);
    lastAppliedUpdatedAtRef.current = Math.max(lastAppliedUpdatedAtRef.current, pb.updatedAt);

    const compensationSec =
      pb.isPlaying && Date.now() - pb.updatedAt > 0 && Date.now() - pb.updatedAt < 2000
        ? (Date.now() - pb.updatedAt) / 1000
        : 0;
    const startTime = clampVideoTime(pb.currentTime + compensationSec, video);

    video.playbackRate = pb.playbackRate;
    setLocalRate(pb.playbackRate);
    video.currentTime = startTime;
    setCurrentTime(startTime);

    if (pb.isPlaying && bothReadyRef.current) {
      video
        .play()
        .then(() => {
          setLocalIsPlaying(true);
          setAutoplayBlocked(false);
        })
        .catch(() => {
          setLocalIsPlaying(false);
          setAutoplayBlocked(true);
        });
    } else {
      video.pause();
      setLocalIsPlaying(false);
    }
  };

  const handleVideoError = () => {
    setLocalReady(false);
    setLocalIsPlaying(false);
    setVideoError(
      'This browser could not play this movie file or codec. Try an MP4 (H.264/AAC) or WebM file.'
    );
    void onReportLocalFile(null);
  };

  // Native <video> events ONLY update local UI and extend isApplyingRemoteRef reset timer.
  // They NEVER write to shared Firestore state.
  const handleTimeUpdate = () => {
    const video = videoRef.current;
    if (!video || isDraggingSeekRef.current) return;
    setCurrentTime(video.currentTime || 0);
  };

  const handleNativePlay = () => {
    setLocalIsPlaying(true);
    if (isApplyingRemoteRef.current) {
      scheduleApplyingRemoteReset();
    }
  };

  const handleNativePause = () => {
    setLocalIsPlaying(false);
    if (isApplyingRemoteRef.current) {
      scheduleApplyingRemoteReset();
    }
  };

  const handleNativeSeekingOrSeeked = () => {
    if (isApplyingRemoteRef.current) {
      scheduleApplyingRemoteReset();
    }
  };

  const handleNativeRateChange = () => {
    const video = videoRef.current;
    if (video) {
      setLocalRate(video.playbackRate);
    }
    if (isApplyingRemoteRef.current) {
      scheduleApplyingRemoteReset();
    }
  };

  // Real user actions -> update local <video> directly + write once to Firestore
  const handlePlayPause = () => {
    if (!bothReady || !localReady) return;
    notifyControlsInteraction();
    const video = videoRef.current;
    if (!video) return;

    const pos = video.currentTime || 0;
    const nextPlaying = video.paused;
    const rate = video.playbackRate || localRate;

    scheduleApplyingRemoteReset();
    if (nextPlaying) {
      video
        .play()
        .then(() => {
          setLocalIsPlaying(true);
          setAutoplayBlocked(false);
        })
        .catch(() => {
          setLocalIsPlaying(false);
          setAutoplayBlocked(true);
        });
    } else {
      video.pause();
      setLocalIsPlaying(false);
      setAutoplayBlocked(false);
    }

    void onEmitPlaybackAction(nextPlaying ? 'play' : 'pause', {
      isPlaying: nextPlaying,
      currentTime: pos,
      playbackRate: rate,
    });
  };

  const handleSeekCommit = (targetTime: number) => {
    if (!bothReady || !localReady) return;
    notifyControlsInteraction();
    const video = videoRef.current;
    const clamped = clampVideoTime(targetTime, video);
    const rate = video?.playbackRate || localRate;
    const isCurrentlyPlaying = video ? !video.paused : localIsPlaying;

    if (video) {
      scheduleApplyingRemoteReset();
      video.currentTime = clamped;
    }
    setCurrentTime(clamped);
    setSeekPreviewTime(null);
    isDraggingSeekRef.current = false;

    void onEmitPlaybackAction('seek', {
      isPlaying: isCurrentlyPlaying,
      currentTime: clamped,
      playbackRate: rate,
    });
  };

  const handleSkip = (deltaSec: number) => {
    const baseTime = videoRef.current?.currentTime ?? currentTime;
    handleSeekCommit(baseTime + deltaSec);
  };

  const handleRateChange = (rate: number) => {
    if (!bothReady || !localReady) return;
    notifyControlsInteraction();
    const video = videoRef.current;
    const pos = video ? video.currentTime || 0 : currentTime;
    const isCurrentlyPlaying = video ? !video.paused : localIsPlaying;

    if (video) {
      scheduleApplyingRemoteReset();
      video.playbackRate = rate;
    }
    setLocalRate(rate);

    void onEmitPlaybackAction('rate', {
      isPlaying: isCurrentlyPlaying,
      currentTime: pos,
      playbackRate: rate,
    });
  };

  // Manual "Sync now" button: sends current local time and play state as a normal seek action
  const handleSyncNow = () => {
    if (!bothReady || !localReady) return;
    notifyControlsInteraction();
    const video = videoRef.current;
    const pos = video ? video.currentTime || 0 : currentTime;
    const isCurrentlyPlaying = video ? !video.paused : localIsPlaying;
    const rate = video?.playbackRate || localRate;

    void onEmitPlaybackAction('seek', {
      isPlaying: isCurrentlyPlaying,
      currentTime: pos,
      playbackRate: rate,
    });
  };

  const handleTapToStart = () => {
    const video = videoRef.current;
    const pb = playbackRef.current;
    if (!video) return;
    setAutoplayBlocked(false);
    scheduleApplyingRemoteReset();
    if (pb) {
      const delayMs = Date.now() - pb.updatedAt;
      const comp = pb.isPlaying && delayMs > 0 && delayMs < 2000 ? delayMs / 1000 : 0;
      const target = clampVideoTime(pb.currentTime + comp, video);
      video.currentTime = target;
      setCurrentTime(target);
      video.playbackRate = pb.playbackRate;
      setLocalRate(pb.playbackRate);
    }
    video
      .play()
      .then(() => setLocalIsPlaying(true))
      .catch(() => setAutoplayBlocked(true));
  };

  const handleToggleCaptions = useCallback(() => {
    notifyControlsInteraction();
    const next = !captionsEnabledRef.current;
    captionsEnabledRef.current = next;
    userToggledCaptionsRef.current = true;
    setCaptionsEnabled(next);
    saveCaptionPreference(next);

    const video = videoRef.current;
    if (!video) return;

    const subtitleTracks = getSubtitleTracks(video);
    for (const track of subtitleTracks) {
      track.mode = next ? 'showing' : 'hidden';
    }
  }, [notifyControlsInteraction]);

  const handleSelectQuality = useCallback(
    (option: QualityOption) => {
      notifyControlsInteraction();
      setSelectedQualityId(option.id);
      if (option.id === 'auto') {
        saveQualityPreference(null);
      } else {
        saveQualityPreference(option.label);
      }
    },
    [notifyControlsInteraction]
  );

  const toggleFullscreen = useCallback(async () => {
    setIsQualityMenuOpen(false);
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

  // Single tap on video viewport toggles controls immediately (never triggers play/pause)
  const handleViewportTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, select, aside, [data-controls-overlay]')) {
      return;
    }
    if (!isFullscreen || !selectedFile) return;

    if (fullscreenControlsVisible) {
      clearControlsAutoHide();
      setFullscreenControlsVisible(false);
    } else {
      setFullscreenControlsVisible(true);
      scheduleControlsAutoHide();
    }
  };

  // Desktop-only mouse hover resets timer; touch pointers are ignored so synthetic mousemove never fights taps
  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isFullscreen || e.pointerType !== 'mouse') return;
    if (!fullscreenControlsVisible) {
      setFullscreenControlsVisible(true);
    }
    scheduleControlsAutoHide();
  };

  const displayedTime = seekPreviewTime !== null ? seekPreviewTime : currentTime;

  let readinessLabel = 'Choose the same movie file to start';
  if (localReady && bothReady) {
    readinessLabel = 'Both ready';
  } else if (localReady && !partnerOnline) {
    readinessLabel = 'File ready · Waiting for partner to join';
  } else if (localReady && !bothReady) {
    readinessLabel = 'Waiting for partner to choose file';
  }

  return (
    <div
      ref={stageRef}
      onPointerMove={handleStagePointerMove}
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

      {/* Main Screening Viewport (100% black & full height in fullscreen; native controls/gestures disabled) */}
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
            disablePictureInPicture
            disableRemotePlayback
            preload="metadata"
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onPlay={handleNativePlay}
            onPause={handleNativePause}
            onEnded={handleNativePause}
            onSeeking={handleNativeSeekingOrSeeked}
            onSeeked={handleNativeSeekingOrSeeked}
            onRateChange={handleNativeRateChange}
            onError={handleVideoError}
            className="w-full h-full object-contain bg-black pointer-events-none"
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
                Select the same local video file on both devices. Nothing is uploaded — playback stays in sync on every play, pause, seek, or speed change.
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

        {/* Fullscreen Top Overlay Bar (smooth fade out after 5s, instant toggle on tap) */}
        {isFullscreen && (
          <>
            <div
              data-controls-overlay
              onClick={(e) => {
                e.stopPropagation();
                notifyControlsInteraction();
              }}
              onPointerDown={() => notifyControlsInteraction()}
              className={`absolute top-0 inset-x-0 z-30 flex items-center justify-between gap-2 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[max(0.75rem,env(safe-area-inset-top))] pb-6 transition-opacity duration-300 ${
                fullscreenControlsVisible
                  ? 'opacity-100 pointer-events-auto'
                  : 'opacity-0 pointer-events-none'
              }`}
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
                    notifyControlsInteraction();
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

            {!fullscreenControlsVisible && unreadCount > 0 && !isFullscreenChatOpen && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setFullscreenControlsVisible(true);
                  scheduleControlsAutoHide();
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
            onClick={(e) => {
              e.stopPropagation();
              onDismissToast();
            }}
            className="absolute top-[max(0.75rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-30 inline-flex items-center gap-2 px-4 py-1.5 rounded-full bg-[#2A2D2C]/95 border border-[#CBCFCD]/25 text-xs text-[#CBCFCD] shadow-lg backdrop-blur-sm whitespace-nowrap"
          >
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <span>{partnerToast}</span>
          </button>
        )}

        {/* Collapsible Chat Overlay inside Fullscreen Mode */}
        {isFullscreen && isFullscreenChatOpen && (
          <div className="absolute inset-y-[max(0.75rem,env(safe-area-inset-top))] right-[max(0.75rem,env(safe-area-inset-right))] left-[max(0.75rem,env(safe-area-inset-left))] sm:left-auto z-40 flex justify-end pointer-events-none pb-[calc(60px+env(safe-area-inset-bottom))]">
            <div className="pointer-events-auto h-full w-full sm:w-auto">
              <ChatPanel
                variant="fullscreen-overlay"
                messages={messages}
                selfId={participantId}
                onSendMessage={onSendMessage}
                chatError={chatError}
                onClearChatError={onClearChatError}
                onClose={onToggleFullscreenChat}
              />
            </div>
          </div>
        )}

        {/* Fullscreen Auto-Hiding Bottom Transport Controls (smooth fade after 5s) */}
        {isFullscreen && (
          <div
            data-controls-overlay
            onClick={(e) => {
              e.stopPropagation();
              notifyControlsInteraction();
            }}
            onPointerDown={() => notifyControlsInteraction()}
            className={`absolute bottom-0 inset-x-0 ${
              isQualityMenuOpen ? 'z-40' : 'z-30'
            } w-full bg-gradient-to-t from-black/90 via-black/65 to-transparent pt-8 pb-[max(0.75rem,env(safe-area-inset-bottom))] pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] flex flex-col gap-1.5 transition-opacity duration-300 ${
              fullscreenControlsVisible
                ? 'opacity-100 pointer-events-auto'
                : 'opacity-0 pointer-events-none'
            }`}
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
                  notifyControlsInteraction();
                }}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  notifyControlsInteraction();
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
              <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto min-w-0">
                <button
                  type="button"
                  onClick={handlePlayPause}
                  disabled={!bothReady || !localReady}
                  aria-label={localIsPlaying ? 'Pause' : 'Play'}
                  className={`w-9 h-9 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
                    !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
                  }`}
                >
                  {localIsPlaying ? (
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
                  value={localRate}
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

                <button
                  type="button"
                  onClick={handleSyncNow}
                  disabled={!bothReady || !localReady}
                  aria-label="Sync now"
                  title="Send my current time to partner"
                  className={`px-2.5 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 inline-flex items-center gap-1 text-[11px] font-medium text-[#CBCFCD] transition-colors whitespace-nowrap shrink-0 ${
                    !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
                  }`}
                >
                  <RefreshCw className="w-3 h-3 text-[#F2644E]" />
                  <span>Sync now</span>
                </button>
              </div>

              <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    notifyControlsInteraction();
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
                    notifyControlsInteraction();
                    const next = Number(e.target.value);
                    setVolume(next);
                    if (next > 0 && muted) setMuted(false);
                  }}
                  aria-label="Volume"
                  className="zarko-range hidden sm:block w-16 md:w-20"
                />

                <PlayerExtraControls
                  captionsEnabled={captionsEnabled}
                  captionsAvailable={captionsAvailable}
                  onToggleCaptions={handleToggleCaptions}
                  selectedQualityId={selectedQualityId}
                  activeQualityLabel={activeQualityLabel}
                  qualityOptions={qualityOptions}
                  onSelectQuality={handleSelectQuality}
                  isMenuOpen={isQualityMenuOpen}
                  onMenuOpenChange={setIsQualityMenuOpen}
                  variant="fullscreen"
                  onInteract={notifyControlsInteraction}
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
        <div
          className={`${
            isQualityMenuOpen ? 'z-40' : 'z-30'
          } w-full bg-[#2A2D2C]/95 border-t border-[#CBCFCD]/15 px-2.5 sm:px-4 py-2 flex flex-col gap-1.5 shrink-0`}
        >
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
            <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto min-w-0">
              <button
                type="button"
                onClick={handlePlayPause}
                disabled={!bothReady || !localReady}
                aria-label={localIsPlaying ? 'Pause' : 'Play'}
                className={`w-9 h-9 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
                  !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
                }`}
              >
                {localIsPlaying ? (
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
                value={localRate}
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

              <button
                type="button"
                onClick={handleSyncNow}
                disabled={!bothReady || !localReady}
                aria-label="Sync now"
                title="Send my current time to partner"
                className={`px-2.5 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 inline-flex items-center gap-1 text-[11px] font-medium text-[#CBCFCD] transition-colors whitespace-nowrap shrink-0 ${
                  !bothReady || !localReady ? 'opacity-40 cursor-not-allowed' : ''
                }`}
              >
                <RefreshCw className="w-3 h-3 text-[#F2644E]" />
                <span>Sync now</span>
              </button>
            </div>

            {/* Local-only Volume, Captions, Quality & Fullscreen */}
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

              <PlayerExtraControls
                captionsEnabled={captionsEnabled}
                captionsAvailable={captionsAvailable}
                onToggleCaptions={handleToggleCaptions}
                selectedQualityId={selectedQualityId}
                activeQualityLabel={activeQualityLabel}
                qualityOptions={qualityOptions}
                onSelectQuality={handleSelectQuality}
                isMenuOpen={isQualityMenuOpen}
                onMenuOpenChange={setIsQualityMenuOpen}
                variant="normal"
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
