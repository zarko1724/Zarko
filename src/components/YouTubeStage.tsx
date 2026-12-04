import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Link2,
  Maximize,
  MessageSquare,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Tv,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  ChatMessage,
  YouTubeAction,
  YouTubePlaybackState,
} from '../../shared/types';
import {
  extractYouTubeVideoId,
  loadYouTubeIframeApi,
  type YTCaptionTrack,
  type YTNamespace,
  type YTPlayerInstance,
} from '../lib/youtube';
import {
  getSavedCaptionPreference,
  getSavedQualityPreference,
  resolvePreferredQualityOption,
  saveCaptionPreference,
  saveQualityPreference,
  YOUTUBE_QUALITY_META,
  type QualityOption,
} from '../lib/playerPreferences';
import { ChatPanel } from './ChatPanel';
import { PlayerExtraControls } from './PlayerExtraControls';

interface YouTubeStageProps {
  participantId: string;
  partnerOnline: boolean;
  partnerAdPlaying: boolean;
  partnerToast: string | null;
  ytPlayback: YouTubePlaybackState | null;
  messages: ChatMessage[];
  unreadCount: number;
  chatError?: string | null;
  isFullscreenChatOpen: boolean;
  onFullscreenChange: (isFs: boolean) => void;
  onToggleFullscreenChat: () => void;
  onSendMessage: (text: string) => Promise<boolean> | void;
  onClearChatError?: () => void;
  onSetAdPlaying: (adPlaying: boolean) => Promise<void>;
  onEmitYouTubeAction: (
    action: YouTubeAction,
    payload: {
      videoId: string;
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
const UI_POLL_MS = 500;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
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

function getYTCaptionTracks(player: YTPlayerInstance): YTCaptionTrack[] {
  try {
    const raw =
      player.getOption?.('captions', 'tracklist') ??
      player.getOption?.('cc', 'tracklist');
    if (Array.isArray(raw)) {
      return raw.filter(
        (t): t is YTCaptionTrack =>
          Boolean(t && typeof t === 'object' && 'languageCode' in t)
      );
    }
  } catch {
    // Ignore unsupported or uninitialized captions module
  }
  return [];
}

function pickPreferredYTTrack(tracks: YTCaptionTrack[]): YTCaptionTrack | null {
  if (tracks.length === 0) return null;
  const english = tracks.find((t) =>
    typeof t.languageCode === 'string' && t.languageCode.toLowerCase().startsWith('en')
  );
  return english || tracks[0];
}

function mapYTQualityLevels(levels: string[] | undefined): QualityOption[] {
  if (!Array.isArray(levels)) return [];
  const seen = new Set<string>();
  const options: QualityOption[] = [];

  for (const level of levels) {
    if (!level || level === 'auto' || level === 'default') continue;
    const meta = YOUTUBE_QUALITY_META[level];
    if (!meta || seen.has(meta.label)) continue;
    seen.add(meta.label);
    options.push({
      id: level,
      label: meta.label,
      height: meta.height,
    });
  }

  return options.sort((a, b) => b.height - a.height);
}

export const YouTubeStage: React.FC<YouTubeStageProps> = ({
  participantId,
  partnerOnline,
  partnerAdPlaying,
  partnerToast,
  ytPlayback,
  messages,
  unreadCount,
  chatError,
  isFullscreenChatOpen,
  onFullscreenChange,
  onToggleFullscreenChat,
  onSendMessage,
  onClearChatError,
  onSetAdPlaying,
  onEmitYouTubeAction,
  onDismissToast,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const playerContainerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const ytApiRef = useRef<YTNamespace | null>(null);
  const playerReadyRef = useRef(false);

  // Strict anti-echo & ordering refs
  const isApplyingRemoteRef = useRef(false);
  const remoteApplyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const autoplayCheckTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const isDraggingSeekRef = useRef(false);
  const appliedUpdateIdsRef = useRef<Set<string>>(new Set());
  const lastAppliedSeqRef = useRef<number>(0);
  const lastAppliedUpdatedAtRef = useRef<number>(0);
  const hasUserInteractedRef = useRef(false);

  // Ad detection refs
  const loadedVideoIdRef = useRef<string>('');
  const mainVideoDurationRef = useRef<number>(0);
  const lastMainTimeRef = useRef<number>(0);
  const lastVideoLoadAtRef = useRef<number>(0);
  const localAdPlayingRef = useRef<boolean>(false);
  const prevPartnerAdPlayingRef = useRef<boolean>(partnerAdPlaying);
  const stuckPlayingCountRef = useRef<number>(0);
  const prevPollTimeRef = useRef<number>(-1);

  // Latest prop refs
  const participantIdRef = useRef(participantId);
  const ytPlaybackRef = useRef<YouTubePlaybackState | null>(ytPlayback);
  const partnerToastRef = useRef<string | null>(partnerToast);
  const partnerAdPlayingRef = useRef<boolean>(partnerAdPlaying);
  const isFullscreenChatOpenRef = useRef<boolean>(isFullscreenChatOpen);
  const volumeRef = useRef(1);
  const mutedRef = useRef(false);

  // Local captions & quality state refs
  const isQualityMenuOpenRef = useRef(false);
  const captionsEnabledRef = useRef<boolean>(getSavedCaptionPreference() ?? false);
  const userToggledCaptionsRef = useRef(false);
  const preferredCaptionTrackRef = useRef<YTCaptionTrack | null>(null);
  const appliedCaptionDefaultForVideoRef = useRef<string>('');
  const appliedSavedQualityForVideoRef = useRef<string>('');

  // Single controls auto-hide timer ref
  const controlsAutoHideTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const [linkInput, setLinkInput] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [activeVideoId, setActiveVideoId] = useState<string>(() => ytPlayback?.videoId || '');
  const [videoTitle, setVideoTitle] = useState<string>('');
  const [playerError, setPlayerError] = useState<string | null>(null);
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
  const [localAdPlaying, setLocalAdPlaying] = useState(false);
  const [showAdFinishedBanner, setShowAdFinishedBanner] = useState(false);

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
  ytPlaybackRef.current = ytPlayback;
  partnerToastRef.current = partnerToast;
  partnerAdPlayingRef.current = partnerAdPlaying;
  isFullscreenChatOpenRef.current = isFullscreenChatOpen;
  volumeRef.current = volume;
  mutedRef.current = muted;
  isQualityMenuOpenRef.current = isQualityMenuOpen;
  captionsEnabledRef.current = captionsEnabled;

  const clearControlsAutoHide = useCallback(() => {
    if (controlsAutoHideTimerRef.current) {
      clearTimeout(controlsAutoHideTimerRef.current);
      controlsAutoHideTimerRef.current = undefined;
    }
  }, []);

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

  useEffect(() => {
    if (!isFullscreen) return;
    if (fullscreenControlsVisible) {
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

  // Full cleanup on unmount (e.g. switching back to Watch from File or leaving room)
  useEffect(() => {
    return () => {
      if (remoteApplyTimerRef.current) clearTimeout(remoteApplyTimerRef.current);
      if (autoplayCheckTimerRef.current) clearTimeout(autoplayCheckTimerRef.current);
      clearControlsAutoHide();
      void onSetAdPlaying(false);
      if (playerRef.current) {
        try {
          playerRef.current.destroy();
        } catch {
          // ignore destroy errors
        }
        playerRef.current = null;
      }
      playerReadyRef.current = false;
      if (playerContainerRef.current) {
        playerContainerRef.current.innerHTML = '';
      }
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
  }, [clearControlsAutoHide, onFullscreenChange, onSetAdPlaying]);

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

  const scheduleAutoplayVerification = useCallback(() => {
    if (autoplayCheckTimerRef.current) {
      clearTimeout(autoplayCheckTimerRef.current);
    }
    autoplayCheckTimerRef.current = setTimeout(() => {
      autoplayCheckTimerRef.current = undefined;
      const player = playerRef.current;
      const YT = ytApiRef.current;
      if (!player || !YT || !playerReadyRef.current) return;
      if (localAdPlayingRef.current || partnerAdPlayingRef.current) return;
      try {
        const st = player.getPlayerState();
        if (st !== YT.PlayerState.PLAYING && st !== YT.PlayerState.BUFFERING) {
          setAutoplayBlocked(true);
        } else {
          setAutoplayBlocked(false);
        }
      } catch {
        // ignore
      }
    }, 900);
  }, []);

  const syncYTCaptionsAndQuality = useCallback((player: YTPlayerInstance) => {
    const vid = loadedVideoIdRef.current;

    // 1. Inspect & sync available captions tracks (purely local)
    try {
      const tracks = getYTCaptionTracks(player);
      const hasTracks = tracks.length > 0;
      setCaptionsAvailable(hasTracks);

      if (hasTracks) {
        const picked = pickPreferredYTTrack(tracks);
        preferredCaptionTrackRef.current = picked;

        const savedCap = getSavedCaptionPreference();
        let shouldEnable = captionsEnabledRef.current;

        if (!userToggledCaptionsRef.current && appliedCaptionDefaultForVideoRef.current !== vid) {
          shouldEnable = savedCap !== null ? savedCap : true;
          appliedCaptionDefaultForVideoRef.current = vid;
          captionsEnabledRef.current = shouldEnable;
          setCaptionsEnabled(shouldEnable);
        }

        if (shouldEnable && picked) {
          player.setOption?.('captions', 'track', picked);
        } else {
          player.setOption?.('captions', 'track', {});
          player.unloadModule?.('captions');
        }
      } else if (!userToggledCaptionsRef.current && appliedCaptionDefaultForVideoRef.current !== vid) {
        const savedCap = getSavedCaptionPreference();
        const fallback = savedCap !== null ? savedCap : false;
        captionsEnabledRef.current = fallback;
        setCaptionsEnabled(fallback);
      }
    } catch {
      // Ignore caption inspection errors
    }

    // 2. Inspect & sync actual available quality renditions (purely local)
    try {
      const rawLevels = player.getAvailableQualityLevels?.();
      const mapped = mapYTQualityLevels(rawLevels);
      if (mapped.length > 0) {
        setQualityOptions(mapped);

        const savedQual = getSavedQualityPreference();
        if (savedQual && appliedSavedQualityForVideoRef.current !== vid) {
          appliedSavedQualityForVideoRef.current = vid;
          const match = resolvePreferredQualityOption(mapped, savedQual);
          if (match) {
            setSelectedQualityId(match.id);
            player.setPlaybackQuality?.(match.id);
          }
        }
      }

      const currentQual = player.getPlaybackQuality?.();
      if (currentQual && YOUTUBE_QUALITY_META[currentQual]) {
        setActiveQualityLabel(YOUTUBE_QUALITY_META[currentQual].label);
      }
    } catch {
      // Ignore quality inspection errors
    }
  }, []);

  // Initialize official YouTube IFrame Player once an activeVideoId exists
  useEffect(() => {
    if (!activeVideoId) return;
    if (playerRef.current) return;

    let cancelled = false;
    loadedVideoIdRef.current = activeVideoId;
    lastVideoLoadAtRef.current = Date.now();

    loadYouTubeIframeApi()
      .then((YT) => {
        if (cancelled) return;
        const container = playerContainerRef.current;
        if (!container) return;

        ytApiRef.current = YT;
        container.innerHTML = '';
        const hostEl = document.createElement('div');
        hostEl.className = 'w-full h-full';
        container.appendChild(hostEl);

        const initialPb = ytPlaybackRef.current;
        const startSeconds =
          initialPb && initialPb.videoId === activeVideoId
            ? Math.max(0, Math.floor(initialPb.currentTime))
            : 0;

        const savedCaptionPref = getSavedCaptionPreference();

        const player = new YT.Player(hostEl, {
          width: '100%',
          height: '100%',
          videoId: activeVideoId,
          playerVars: {
            playsinline: 1,
            controls: 0,
            modestbranding: 1,
            rel: 0,
            disablekb: 1,
            fs: 0,
            iv_load_policy: 3,
            cc_load_policy: savedCaptionPref === false ? 0 : 1,
            origin: typeof window !== 'undefined' ? window.location.origin : '',
          },
          events: {
            onReady: (event) => {
              if (cancelled) {
                try {
                  event.target.destroy();
                } catch {
                  // ignore
                }
                return;
              }
              playerRef.current = event.target;
              playerReadyRef.current = true;
              setPlayerError(null);

              try {
                event.target.loadModule?.('captions');
                event.target.setVolume(Math.round(volumeRef.current * 100));
                if (mutedRef.current) {
                  event.target.mute();
                } else {
                  event.target.unMute();
                }
                const data = event.target.getVideoData();
                if (data?.title) setVideoTitle(data.title);
                const dur = event.target.getDuration();
                if (Number.isFinite(dur) && dur > 0) {
                  mainVideoDurationRef.current = dur;
                  setDuration(dur);
                }
              } catch {
                // ignore
              }

              syncYTCaptionsAndQuality(event.target);

              const latestPb = ytPlaybackRef.current;
              if (latestPb && latestPb.videoId === loadedVideoIdRef.current) {
                appliedUpdateIdsRef.current.add(latestPb.updateId);
                lastAppliedSeqRef.current = Math.max(lastAppliedSeqRef.current, latestPb.seq);
                lastAppliedUpdatedAtRef.current = Math.max(
                  lastAppliedUpdatedAtRef.current,
                  latestPb.updatedAt
                );

                scheduleApplyingRemoteReset();
                try {
                  event.target.setPlaybackRate(latestPb.playbackRate);
                  setLocalRate(latestPb.playbackRate);
                  const delayMs = Date.now() - latestPb.updatedAt;
                  const comp =
                    latestPb.isPlaying && delayMs > 0 && delayMs < 2000 ? delayMs / 1000 : 0;
                  const target = Math.max(0, latestPb.currentTime + comp);
                  setCurrentTime(target);
                  lastMainTimeRef.current = target;

                  if (latestPb.isPlaying && !partnerAdPlayingRef.current) {
                    event.target.seekTo(target, true);
                    event.target.playVideo();
                    scheduleAutoplayVerification();
                  } else {
                    event.target.seekTo(target, true);
                    event.target.pauseVideo();
                    setLocalIsPlaying(false);
                  }
                } catch {
                  // ignore
                }
              }
            },
            onApiChange: (event) => {
              syncYTCaptionsAndQuality(event.target);
            },
            onPlaybackQualityChange: (event) => {
              const meta = YOUTUBE_QUALITY_META[event.data];
              if (meta) {
                setActiveQualityLabel(meta.label);
              }
              syncYTCaptionsAndQuality(event.target);
            },
            onStateChange: (event) => {
              // NEVER write to Firestore from player state events
              const api = ytApiRef.current;
              if (!api) return;
              if (event.data === api.PlayerState.PLAYING) {
                setLocalIsPlaying(true);
                setAutoplayBlocked(false);
                try {
                  const data = event.target.getVideoData();
                  if (data?.title && data.video_id === loadedVideoIdRef.current) {
                    setVideoTitle(data.title);
                  }
                } catch {
                  // ignore
                }
                syncYTCaptionsAndQuality(event.target);
              } else if (
                event.data === api.PlayerState.CUED ||
                event.data === api.PlayerState.BUFFERING
              ) {
                syncYTCaptionsAndQuality(event.target);
              } else if (
                event.data === api.PlayerState.PAUSED ||
                event.data === api.PlayerState.ENDED
              ) {
                setLocalIsPlaying(false);
              }

              if (isApplyingRemoteRef.current) {
                scheduleApplyingRemoteReset();
              }
            },
            onPlaybackRateChange: (event) => {
              // NEVER write to Firestore from player rate events
              setLocalRate(event.data);
              if (isApplyingRemoteRef.current) {
                scheduleApplyingRemoteReset();
              }
            },
            onError: (event) => {
              const code = event.data;
              if (code === 2 || code === 5 || code === 100 || code === 101 || code === 150) {
                setPlayerError('This video cannot be played here. Please try another link.');
                setLocalIsPlaying(false);
              }
            },
          },
        });

        playerRef.current = player;
        if (startSeconds > 0) {
          setCurrentTime(startSeconds);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setPlayerError('Unable to load YouTube player. Check your connection and try again.');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeVideoId, scheduleApplyingRemoteReset, scheduleAutoplayVerification, syncYTCaptionsAndQuality]);

  // Apply ONLY genuine remote YouTube playback events (strict event-based sync, zero auto-drift)
  useEffect(() => {
    if (!ytPlayback || !ytPlayback.videoId) return;

    // Rule Part 4 #2: While my player is showing an ad, ignore incoming remote updates
    if (localAdPlayingRef.current) {
      return;
    }

    // 1. Ignore own writes
    if (ytPlayback.updatedBy && ytPlayback.updatedBy === participantIdRef.current) {
      appliedUpdateIdsRef.current.add(ytPlayback.updateId);
      lastAppliedSeqRef.current = Math.max(lastAppliedSeqRef.current, ytPlayback.seq);
      lastAppliedUpdatedAtRef.current = Math.max(
        lastAppliedUpdatedAtRef.current,
        ytPlayback.updatedAt
      );
      return;
    }

    // 2. Ignore already-applied updateId
    if (ytPlayback.updateId && appliedUpdateIdsRef.current.has(ytPlayback.updateId)) {
      return;
    }

    // 3. Ignore older updates
    const isOlderSeq = ytPlayback.seq < lastAppliedSeqRef.current;
    const isSameSeqOlderTime =
      ytPlayback.seq === lastAppliedSeqRef.current &&
      ytPlayback.action !== 'init' &&
      ytPlayback.action !== 'load' &&
      ytPlayback.updatedAt <= lastAppliedUpdatedAtRef.current;

    if (isOlderSeq || isSameSeqOlderTime) {
      return;
    }

    appliedUpdateIdsRef.current.add(ytPlayback.updateId);
    lastAppliedSeqRef.current = ytPlayback.seq;
    lastAppliedUpdatedAtRef.current = ytPlayback.updatedAt;

    const videoChanged = ytPlayback.videoId !== loadedVideoIdRef.current;
    if (videoChanged || ytPlayback.action === 'load') {
      loadedVideoIdRef.current = ytPlayback.videoId;
      mainVideoDurationRef.current = 0;
      lastMainTimeRef.current = ytPlayback.currentTime;
      lastVideoLoadAtRef.current = Date.now();
      stuckPlayingCountRef.current = 0;
      prevPollTimeRef.current = -1;
      preferredCaptionTrackRef.current = null;
      appliedCaptionDefaultForVideoRef.current = '';
      appliedSavedQualityForVideoRef.current = '';
      userToggledCaptionsRef.current = false;
      setCaptionsAvailable(false);
      setQualityOptions([]);
      setSelectedQualityId('auto');
      setActiveQualityLabel(null);
      setIsQualityMenuOpen(false);
      setPlayerError(null);
      setVideoTitle('');
      setShowAdFinishedBanner(false);
      setAutoplayBlocked(false);
      setCurrentTime(ytPlayback.currentTime);
      setDuration(0);
      setActiveVideoId(ytPlayback.videoId);

      const player = playerRef.current;
      if (player && playerReadyRef.current) {
        scheduleApplyingRemoteReset();
        try {
          player.setPlaybackRate(ytPlayback.playbackRate);
          setLocalRate(ytPlayback.playbackRate);
          if (ytPlayback.isPlaying && !partnerAdPlayingRef.current) {
            player.loadVideoById(ytPlayback.videoId, ytPlayback.currentTime);
            scheduleAutoplayVerification();
          } else {
            player.cueVideoById(ytPlayback.videoId, ytPlayback.currentTime);
            setLocalIsPlaying(false);
          }
        } catch {
          // ignore
        }
      } else if (player && !playerReadyRef.current) {
        try {
          player.destroy();
        } catch {
          // ignore
        }
        playerRef.current = null;
        if (playerContainerRef.current) {
          playerContainerRef.current.innerHTML = '';
        }
      }
      return;
    }

    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;

    scheduleApplyingRemoteReset();

    try {
      const getSafePlayerTime = () => {
        try {
          const t = player.getCurrentTime();
          return Number.isFinite(t) ? t : 0;
        } catch {
          return 0;
        }
      };

      if (ytPlayback.action === 'play') {
        setShowAdFinishedBanner(false);
        const delayMs = Date.now() - ytPlayback.updatedAt;
        const comp = delayMs > 0 && delayMs < 2000 ? delayMs / 1000 : 0;
        const target = Math.max(0, ytPlayback.currentTime + comp);

        player.setPlaybackRate(ytPlayback.playbackRate);
        setLocalRate(ytPlayback.playbackRate);
        if (Math.abs(getSafePlayerTime() - target) > 0.8) {
          player.seekTo(target, true);
          setCurrentTime(target);
          lastMainTimeRef.current = target;
        }

        if (!partnerAdPlayingRef.current) {
          player.playVideo();
          scheduleAutoplayVerification();
        }
      } else if (ytPlayback.action === 'pause') {
        player.pauseVideo();
        setLocalIsPlaying(false);
        setAutoplayBlocked(false);
        player.setPlaybackRate(ytPlayback.playbackRate);
        setLocalRate(ytPlayback.playbackRate);
        if (Math.abs(getSafePlayerTime() - ytPlayback.currentTime) > 0.8) {
          player.seekTo(ytPlayback.currentTime, true);
          setCurrentTime(ytPlayback.currentTime);
          lastMainTimeRef.current = ytPlayback.currentTime;
        }
      } else if (ytPlayback.action === 'seek') {
        // Seek only if drifted beyond threshold and preserve current play or pause state
        player.setPlaybackRate(ytPlayback.playbackRate);
        setLocalRate(ytPlayback.playbackRate);
        if (Math.abs(getSafePlayerTime() - ytPlayback.currentTime) > 0.4) {
          player.seekTo(ytPlayback.currentTime, true);
          setCurrentTime(ytPlayback.currentTime);
          lastMainTimeRef.current = ytPlayback.currentTime;
        }
      } else if (ytPlayback.action === 'rate') {
        player.setPlaybackRate(ytPlayback.playbackRate);
        setLocalRate(ytPlayback.playbackRate);
      } else if (ytPlayback.action === 'init') {
        player.setPlaybackRate(ytPlayback.playbackRate);
        setLocalRate(ytPlayback.playbackRate);
        if (Math.abs(getSafePlayerTime() - ytPlayback.currentTime) > 0.8) {
          player.seekTo(ytPlayback.currentTime, true);
          setCurrentTime(ytPlayback.currentTime);
        }
        if (ytPlayback.isPlaying && !partnerAdPlayingRef.current) {
          player.playVideo();
          scheduleAutoplayVerification();
        } else {
          player.pauseVideo();
          setLocalIsPlaying(false);
        }
      }
    } catch {
      // ignore player error
    }
  }, [ytPlayback, scheduleApplyingRemoteReset, scheduleAutoplayVerification]);

  // Partner ad handling: auto-pause ONLY when partner has adPlaying: true
  useEffect(() => {
    const wasPartnerAd = prevPartnerAdPlayingRef.current;
    prevPartnerAdPlayingRef.current = partnerAdPlaying;

    if (partnerAdPlaying) {
      setShowAdFinishedBanner(false);
      if (!localAdPlayingRef.current && playerRef.current && playerReadyRef.current) {
        try {
          const YT = ytApiRef.current;
          const st = playerRef.current.getPlayerState();
          if (!YT || st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING) {
            scheduleApplyingRemoteReset();
            playerRef.current.pauseVideo();
            setLocalIsPlaying(false);
          }
        } catch {
          // ignore
        }
      }
    } else if (wasPartnerAd && !partnerAdPlaying) {
      // Partner ad ended: keep both paused, show banner, wait for user to press Play
      if (!localAdPlayingRef.current) {
        setShowAdFinishedBanner(true);
      }
    }
  }, [partnerAdPlaying, scheduleApplyingRemoteReset]);

  // Local UI progress readout + reliable Ad Detection (never triggers seek or Firestore playback sync!)
  useEffect(() => {
    if (!activeVideoId) return;

    const timer = setInterval(() => {
      const player = playerRef.current;
      const YT = ytApiRef.current;
      if (!player || !YT || !playerReadyRef.current) return;

      try {
        const state = player.getPlayerState();
        const vidData = player.getVideoData();
        const reportedId = typeof vidData?.video_id === 'string' ? vidData.video_id : '';
        const reportedTitle = typeof vidData?.title === 'string' ? vidData.title : '';
        const dur = player.getDuration();
        const pos = player.getCurrentTime();

        const sinceLoadMs = Date.now() - lastVideoLoadAtRef.current;

        // Ad Detection (only after initial 1200ms load settle window)
        let detectedAd = localAdPlayingRef.current;
        if (sinceLoadMs > 1200 && loadedVideoIdRef.current) {
          const idMismatch =
            reportedId.length > 0 && reportedId !== loadedVideoIdRef.current;

          const shortAdDuration =
            mainVideoDurationRef.current >= 60 &&
            dur > 0 &&
            dur < Math.min(45, mainVideoDurationRef.current * 0.4);

          let timeMismatch = false;
          if (state === YT.PlayerState.PLAYING) {
            if (prevPollTimeRef.current >= 0 && Math.abs(pos - prevPollTimeRef.current) < 0.05) {
              stuckPlayingCountRef.current += 1;
            } else {
              stuckPlayingCountRef.current = 0;
            }
            prevPollTimeRef.current = pos;

            const anomalousReset =
              lastMainTimeRef.current > 60 &&
              dur > 0 &&
              dur < mainVideoDurationRef.current * 0.5 &&
              pos < 45;

            const durationMismatchWhileStuck =
              stuckPlayingCountRef.current >= 5 &&
              mainVideoDurationRef.current > 0 &&
              dur > 0 &&
              Math.abs(dur - mainVideoDurationRef.current) > 2;

            timeMismatch = anomalousReset || durationMismatchWhileStuck;
          } else {
            stuckPlayingCountRef.current = 0;
            prevPollTimeRef.current = -1;
          }

          if (!localAdPlayingRef.current) {
            if (
              (state === YT.PlayerState.PLAYING || state === YT.PlayerState.BUFFERING) &&
              (idMismatch || shortAdDuration || timeMismatch)
            ) {
              detectedAd = true;
            }
          } else {
            // Currently in ad: check if back on the main video
            const backOnMainVideo =
              reportedId === loadedVideoIdRef.current &&
              (mainVideoDurationRef.current === 0 ||
                dur >= 45 ||
                Math.abs(dur - mainVideoDurationRef.current) <= 5);

            if (backOnMainVideo && !shortAdDuration && !timeMismatch) {
              detectedAd = false;
            }
          }
        }

        // Handle adPlaying transitions
        if (detectedAd !== localAdPlayingRef.current) {
          localAdPlayingRef.current = detectedAd;
          setLocalAdPlaying(detectedAd);
          void onSetAdPlaying(detectedAd);

          if (detectedAd) {
            setShowAdFinishedBanner(false);
          } else {
            // My ad just ended: pause BOTH videos & show "Ad finished" if partner isn't in an ad
            try {
              scheduleApplyingRemoteReset();
              player.pauseVideo();
              setLocalIsPlaying(false);
            } catch {
              // ignore
            }
            if (!partnerAdPlayingRef.current) {
              setShowAdFinishedBanner(true);
            }
          }
        }

        // Update local UI progress bar ONLY when main video is active (not an ad & not dragging)
        if (!detectedAd && !isDraggingSeekRef.current) {
          if (Number.isFinite(dur) && dur > 0) {
            if (reportedId === loadedVideoIdRef.current || mainVideoDurationRef.current === 0) {
              mainVideoDurationRef.current = Math.max(mainVideoDurationRef.current, dur);
              setDuration(dur);
            }
          }
          if (Number.isFinite(pos) && pos >= 0) {
            setCurrentTime(pos);
            if (!isApplyingRemoteRef.current) {
              lastMainTimeRef.current = pos;
            }
          }
          if (reportedTitle && reportedId === loadedVideoIdRef.current) {
            setVideoTitle(reportedTitle);
          }
        }
      } catch {
        // Safely ignore transient YouTube IFrame API errors
      }
    }, UI_POLL_MS);

    return () => clearInterval(timer);
  }, [activeVideoId, onSetAdPlaying, scheduleApplyingRemoteReset]);

  // Apply local volume & mute
  useEffect(() => {
    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;
    try {
      player.setVolume(Math.round(volume * 100));
      if (muted || volume === 0) {
        player.mute();
      } else {
        player.unMute();
      }
    } catch {
      // ignore
    }
  }, [volume, muted, activeVideoId]);

  const handleLoadSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    hasUserInteractedRef.current = true;
    const extracted = extractYouTubeVideoId(linkInput);
    if (!extracted) {
      setLinkError('This does not look like a valid YouTube link.');
      return;
    }

    setLinkError(null);
    setPlayerError(null);
    setShowAdFinishedBanner(false);
    setAutoplayBlocked(false);

    if (localAdPlayingRef.current) {
      localAdPlayingRef.current = false;
      setLocalAdPlaying(false);
      void onSetAdPlaying(false);
    }

    loadedVideoIdRef.current = extracted;
    mainVideoDurationRef.current = 0;
    lastMainTimeRef.current = 0;
    lastVideoLoadAtRef.current = Date.now();
    stuckPlayingCountRef.current = 0;
    prevPollTimeRef.current = -1;
    preferredCaptionTrackRef.current = null;
    appliedCaptionDefaultForVideoRef.current = '';
    appliedSavedQualityForVideoRef.current = '';
    userToggledCaptionsRef.current = false;
    setCaptionsAvailable(false);
    setQualityOptions([]);
    setSelectedQualityId('auto');
    setActiveQualityLabel(null);
    setIsQualityMenuOpen(false);
    setVideoTitle('');
    setCurrentTime(0);
    setDuration(0);
    setActiveVideoId(extracted);

    if (playerRef.current && playerReadyRef.current) {
      scheduleApplyingRemoteReset();
      try {
        playerRef.current.cueVideoById(extracted, 0);
        setLocalIsPlaying(false);
      } catch {
        // ignore
      }
    } else if (playerRef.current && !playerReadyRef.current) {
      try {
        playerRef.current.destroy();
      } catch {
        // ignore
      }
      playerRef.current = null;
      if (playerContainerRef.current) {
        playerContainerRef.current.innerHTML = '';
      }
    }

    void onEmitYouTubeAction('load', {
      videoId: extracted,
      isPlaying: false,
      currentTime: 0,
      playbackRate: localRate,
    });
  };

  // Explicit user actions -> update local player & write once to Firestore
  const handlePlayPause = () => {
    if (!activeVideoId || !playerReadyRef.current || !playerRef.current) return;
    if (localAdPlayingRef.current || partnerAdPlayingRef.current) return;

    hasUserInteractedRef.current = true;
    notifyControlsInteraction();
    setShowAdFinishedBanner(false);
    setAutoplayBlocked(false);

    const YT = ytApiRef.current;
    let pos = currentTime;
    let currentlyPlaying = localIsPlaying;
    let rate = localRate;

    try {
      pos = playerRef.current.getCurrentTime() || currentTime;
      rate = playerRef.current.getPlaybackRate() || localRate;
      if (YT) {
        const st = playerRef.current.getPlayerState();
        currentlyPlaying = st === YT.PlayerState.PLAYING || st === YT.PlayerState.BUFFERING;
      }
    } catch {
      // fallback to state
    }

    const nextPlaying = !currentlyPlaying;
    scheduleApplyingRemoteReset();

    try {
      if (nextPlaying) {
        playerRef.current.playVideo();
        setLocalIsPlaying(true);
      } else {
        playerRef.current.pauseVideo();
        setLocalIsPlaying(false);
      }
    } catch {
      // ignore
    }

    void onEmitYouTubeAction(nextPlaying ? 'play' : 'pause', {
      videoId: loadedVideoIdRef.current || activeVideoId,
      isPlaying: nextPlaying,
      currentTime: pos,
      playbackRate: rate,
    });
  };

  const handleSeekCommit = (targetTime: number) => {
    if (!activeVideoId || !playerReadyRef.current || !playerRef.current) return;
    if (localAdPlayingRef.current || partnerAdPlayingRef.current) return;

    hasUserInteractedRef.current = true;
    notifyControlsInteraction();
    const maxDur = duration > 0 ? duration : Infinity;
    const clamped = Math.min(maxDur, Math.max(0, targetTime));

    scheduleApplyingRemoteReset();
    try {
      playerRef.current.seekTo(clamped, true);
    } catch {
      // ignore
    }
    setCurrentTime(clamped);
    lastMainTimeRef.current = clamped;
    setSeekPreviewTime(null);
    isDraggingSeekRef.current = false;

    void onEmitYouTubeAction('seek', {
      videoId: loadedVideoIdRef.current || activeVideoId,
      isPlaying: localIsPlaying,
      currentTime: clamped,
      playbackRate: localRate,
    });
  };

  const handleSkip = (deltaSec: number) => {
    let baseTime = currentTime;
    try {
      if (playerRef.current && playerReadyRef.current) {
        baseTime = playerRef.current.getCurrentTime() || currentTime;
      }
    } catch {
      // fallback
    }
    handleSeekCommit(baseTime + deltaSec);
  };

  const handleRateChange = (rate: number) => {
    if (!activeVideoId || !playerReadyRef.current || !playerRef.current) return;
    if (localAdPlayingRef.current || partnerAdPlayingRef.current) return;

    hasUserInteractedRef.current = true;
    notifyControlsInteraction();

    let pos = currentTime;
    try {
      pos = playerRef.current.getCurrentTime() || currentTime;
      scheduleApplyingRemoteReset();
      playerRef.current.setPlaybackRate(rate);
    } catch {
      // ignore
    }
    setLocalRate(rate);

    void onEmitYouTubeAction('rate', {
      videoId: loadedVideoIdRef.current || activeVideoId,
      isPlaying: localIsPlaying,
      currentTime: pos,
      playbackRate: rate,
    });
  };

  const handleTapToStart = () => {
    hasUserInteractedRef.current = true;
    setAutoplayBlocked(false);
    const player = playerRef.current;
    const pb = ytPlaybackRef.current;
    if (!player || !playerReadyRef.current) return;

    scheduleApplyingRemoteReset();
    try {
      if (mutedRef.current) {
        player.mute();
      } else {
        player.unMute();
      }
      player.setVolume(Math.round(volumeRef.current * 100));
      if (pb && pb.videoId === loadedVideoIdRef.current) {
        const delayMs = Date.now() - pb.updatedAt;
        const comp = pb.isPlaying && delayMs > 0 && delayMs < 2000 ? delayMs / 1000 : 0;
        const target = Math.max(0, pb.currentTime + comp);
        player.seekTo(target, true);
        setCurrentTime(target);
        lastMainTimeRef.current = target;
        player.setPlaybackRate(pb.playbackRate);
        setLocalRate(pb.playbackRate);
      }
      player.playVideo();
      setLocalIsPlaying(true);
    } catch {
      // ignore
    }
  };

  const handleToggleCaptions = useCallback(() => {
    notifyControlsInteraction();
    const next = !captionsEnabledRef.current;
    captionsEnabledRef.current = next;
    userToggledCaptionsRef.current = true;
    setCaptionsEnabled(next);
    saveCaptionPreference(next);

    const player = playerRef.current;
    if (!player || !playerReadyRef.current) return;

    try {
      if (next) {
        player.loadModule?.('captions');
        const tracks = getYTCaptionTracks(player);
        const track = preferredCaptionTrackRef.current || pickPreferredYTTrack(tracks);
        if (track) {
          preferredCaptionTrackRef.current = track;
          player.setOption?.('captions', 'track', track);
        }
      } else {
        player.setOption?.('captions', 'track', {});
        player.unloadModule?.('captions');
      }
    } catch {
      // Ignore caption toggle errors when player has no tracks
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

      const player = playerRef.current;
      if (!player || !playerReadyRef.current) return;

      try {
        if (option.id === 'auto') {
          player.setPlaybackQuality?.('default');
        } else {
          player.setPlaybackQuality?.(option.id);
        }
      } catch {
        // Ignore quality switch errors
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
        // Fallback to CSS pseudo-fullscreen
      }
    }

    setIsPseudoFullscreen(true);
    void lockLandscapeOrientation();
  }, [isFullscreen]);

  // Single tap on video toggles controls immediately (never triggers play/pause)
  const handleViewportTap = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('button, input, select, aside, form, [data-controls-overlay]')) {
      return;
    }
    if (!isFullscreen || !activeVideoId) return;

    if (fullscreenControlsVisible) {
      clearControlsAutoHide();
      setFullscreenControlsVisible(false);
    } else {
      setFullscreenControlsVisible(true);
      scheduleControlsAutoHide();
    }
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isFullscreen || e.pointerType !== 'mouse') return;
    if (!fullscreenControlsVisible) {
      setFullscreenControlsVisible(true);
    }
    scheduleControlsAutoHide();
  };

  const displayedTime = seekPreviewTime !== null ? seekPreviewTime : currentTime;
  const controlsDisabled =
    !activeVideoId || Boolean(playerError) || localAdPlaying || partnerAdPlaying;

  let adBannerText: string | null = null;
  if (localAdPlaying && partnerAdPlaying) {
    adBannerText = 'Both of you are watching an ad...';
  } else if (partnerAdPlaying) {
    adBannerText = 'Partner is watching an ad...';
  } else if (localAdPlaying) {
    adBannerText = 'You are watching an ad... Partner is paused until it finishes.';
  } else if (showAdFinishedBanner) {
    adBannerText = 'Ad finished. Press Play to continue together.';
  }

  let statusLabel = 'Paste a YouTube link to watch together';
  if (activeVideoId) {
    statusLabel = videoTitle || `YouTube · ${activeVideoId}`;
  } else if (!partnerOnline) {
    statusLabel = 'Paste a YouTube link · Waiting for partner';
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
      {/* Normal-mode YouTube Link Input Bar (hidden in fullscreen) */}
      {!isFullscreen && (
        <div className="z-20 w-full bg-[#2A2D2C]/95 border-b border-[#CBCFCD]/15 px-3 sm:px-4 py-2 flex flex-col gap-1.5 shrink-0">
          <form onSubmit={handleLoadSubmit} className="flex items-center gap-2">
            <div className="relative flex-1 min-w-0 flex items-center">
              <Link2 className="w-3.5 h-3.5 text-[#CBCFCD]/55 absolute left-3 pointer-events-none" />
              <input
                type="text"
                value={linkInput}
                onChange={(e) => {
                  setLinkInput(e.target.value);
                  if (linkError) setLinkError(null);
                }}
                placeholder="Paste YouTube link (watch, shorts, youtu.be)..."
                aria-label="YouTube video link"
                className="w-full pl-8 pr-3 py-1.5 rounded-full bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs text-[#CBCFCD] placeholder:text-[#CBCFCD]/45 focus:outline-none focus:border-[#CBCFCD]/70 min-h-[34px]"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/25 text-xs font-medium text-[#CBCFCD] transition-colors whitespace-nowrap shrink-0 min-h-[34px]"
            >
              Load
            </button>
          </form>

          {linkError ? (
            <p className="text-[11px] text-[#F2644E] px-1">{linkError}</p>
          ) : (
            <div className="flex items-center gap-2 px-1 min-w-0">
              <span
                className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  activeVideoId ? 'coral-glow-dot' : 'bg-[#CBCFCD]/40'
                }`}
                aria-hidden="true"
              />
              <span className="text-[11px] font-medium text-[#CBCFCD]/85 truncate">
                {statusLabel}
              </span>
            </div>
          )}
        </div>
      )}

      {/* Main Screening Viewport (pure black, tap toggles controls in fullscreen) */}
      <div
        onClick={handleViewportTap}
        className={`relative flex-1 min-h-0 w-full flex items-center justify-center touch-manipulation ${
          isFullscreen ? 'bg-black' : 'bg-[#0D0D0D]'
        }`}
      >
        {activeVideoId ? (
          <div
            ref={playerContainerRef}
            className="w-full h-full pointer-events-none bg-black"
          />
        ) : (
          <div className="w-full max-w-md mx-auto px-5 py-6 text-center">
            <div className="rounded-3xl bg-[#2A2D2C]/90 border border-[#CBCFCD]/15 p-5 sm:p-8 shadow-2xl">
              <div className="w-11 h-11 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 flex items-center justify-center mx-auto mb-3.5">
                <Tv className="w-5 h-5 text-[#F2644E]" />
              </div>
              <h2 className="font-display text-base sm:text-xl font-bold uppercase tracking-tight text-[#CBCFCD]">
                PASTE A YOUTUBE LINK
              </h2>
              <p className="mt-2 text-xs sm:text-sm font-light text-[#CBCFCD]/75 leading-relaxed">
                Paste any YouTube watch, Shorts, or youtu.be link above and press Load to watch together in sync.
              </p>
            </div>
          </div>
        )}

        {/* Ad Status / Ad Finished Banner */}
        {adBannerText && (
          <div className="absolute top-[max(0.75rem,env(safe-area-inset-top))] left-1/2 -translate-x-1/2 z-30 max-w-[92%] px-4 py-2 rounded-full bg-[#2A2D2C]/95 border border-[#F2644E]/55 text-xs font-medium text-[#CBCFCD] shadow-xl flex items-center gap-2 backdrop-blur-sm text-center">
            <span className="w-2 h-2 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <span className="truncate">{adBannerText}</span>
          </div>
        )}

        {/* Fullscreen Top Overlay Bar (5s auto-hide with smooth fade) */}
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
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    activeVideoId ? 'coral-glow-dot' : 'bg-[#CBCFCD]/40'
                  }`}
                  aria-hidden="true"
                />
                <span className="text-xs font-medium text-[#CBCFCD] truncate">
                  {statusLabel}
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

        {/* Embed Blocked / Invalid Video Error State */}
        {playerError && (
          <div className="absolute inset-0 z-20 flex items-center justify-center p-4 bg-[#0D0D0D]/90">
            <div className="max-w-sm rounded-2xl bg-[#2A2D2C] border border-[#F2644E]/45 p-5 text-center">
              <AlertTriangle className="w-6 h-6 text-[#F2644E] mx-auto mb-2" />
              <p className="text-xs sm:text-sm text-[#CBCFCD] leading-relaxed">{playerError}</p>
            </div>
          </div>
        )}

        {/* Mobile Autoplay Tap-to-Start Overlay */}
        {autoplayBlocked && activeVideoId && !playerError && !localAdPlaying && !partnerAdPlaying && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-[#0D0D0D]/75">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleTapToStart();
              }}
              className="inline-flex items-center gap-2.5 px-6 py-3.5 rounded-full glossy-black-btn border border-[#CBCFCD]/25 text-sm font-medium text-[#CBCFCD] shadow-xl transition-transform hover:scale-[1.02]"
            >
              <Play className="w-4 h-4 text-[#F2644E]" />
              <span>Tap to start</span>
            </button>
          </div>
        )}

        {/* Remote Action Toast (placed below ad banner if both shown) */}
        {partnerToast && !adBannerText && (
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

        {/* Fullscreen Auto-Hiding Bottom Transport Controls */}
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
                disabled={controlsDisabled || duration <= 0}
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
                aria-label="Seek YouTube video"
                className={`zarko-range flex-1 min-w-[80px] ${
                  controlsDisabled || duration <= 0 ? 'opacity-40 cursor-not-allowed' : ''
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
                  disabled={controlsDisabled}
                  aria-label={localIsPlaying ? 'Pause' : 'Play'}
                  className={`w-9 h-9 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
                    controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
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
                  disabled={controlsDisabled}
                  aria-label="Back 10 seconds"
                  className={`px-2.5 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
                    controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
                  }`}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>10s</span>
                </button>

                <button
                  type="button"
                  onClick={() => handleSkip(10)}
                  disabled={controlsDisabled}
                  aria-label="Forward 10 seconds"
                  className={`px-2.5 h-8 rounded-full bg-[#0D0D0D]/85 hover:bg-[#0D0D0D] border border-[#CBCFCD]/25 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
                    controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
                  }`}
                >
                  <span>10s</span>
                  <RotateCw className="w-3.5 h-3.5" />
                </button>

                <select
                  value={localRate}
                  disabled={controlsDisabled}
                  onChange={(e) => handleRateChange(Number(e.target.value))}
                  aria-label="Playback speed"
                  className={`px-2.5 h-8 rounded-full bg-[#0D0D0D]/85 border border-[#CBCFCD]/25 text-[11px] font-mono-tabular text-[#CBCFCD] focus:outline-none shrink-0 ${
                    controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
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

      {/* Normal-mode YouTube Custom Transport Bar (hidden in fullscreen) */}
      {!isFullscreen && (
        <div
          className={`${
            isQualityMenuOpen ? 'z-40' : 'z-30'
          } w-full bg-[#2A2D2C]/95 border-t border-[#CBCFCD]/15 px-2.5 sm:px-4 py-2 flex flex-col gap-1.5 shrink-0`}
        >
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
              disabled={controlsDisabled || duration <= 0}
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
              aria-label="Seek YouTube video"
              className={`zarko-range flex-1 min-w-[80px] ${
                controlsDisabled || duration <= 0 ? 'opacity-40 cursor-not-allowed' : ''
              }`}
            />
            <span className="text-[11px] font-mono-tabular text-[#CBCFCD]/65 whitespace-nowrap shrink-0">
              {formatTime(duration)}
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto min-w-0">
              <button
                type="button"
                onClick={handlePlayPause}
                disabled={controlsDisabled}
                aria-label={localIsPlaying ? 'Pause' : 'Play'}
                className={`w-9 h-9 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
                  controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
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
                disabled={controlsDisabled}
                aria-label="Back 10 seconds"
                title="-10s"
                className={`px-2.5 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
                  controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
                }`}
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>10s</span>
              </button>

              <button
                type="button"
                onClick={() => handleSkip(10)}
                disabled={controlsDisabled}
                aria-label="Forward 10 seconds"
                title="+10s"
                className={`px-2.5 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 inline-flex items-center gap-1 text-[11px] font-mono-tabular text-[#CBCFCD] transition-colors shrink-0 ${
                  controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
                }`}
              >
                <span>10s</span>
                <RotateCw className="w-3.5 h-3.5" />
              </button>

              <select
                value={localRate}
                disabled={controlsDisabled}
                onChange={(e) => handleRateChange(Number(e.target.value))}
                aria-label="Playback speed"
                className={`px-2.5 h-8 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 text-[11px] font-mono-tabular text-[#CBCFCD] focus:outline-none shrink-0 ${
                  controlsDisabled ? 'opacity-40 cursor-not-allowed' : ''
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
