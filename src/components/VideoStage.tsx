import React, { useCallback, useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  FileVideo,
  Link2,
  Maximize,
  Minimize,
  MonitorUp,
  Pause,
  Play,
  Volume2,
  X,
} from 'lucide-react';
import type { MediaSource, PlaybackState, PlaybackUpdatePayload } from '../../shared/types';
import { parseVideoUrl } from '../lib/videoSource';

interface VideoStageProps {
  mediaSource: MediaSource;
  playback: PlaybackState;
  clockOffsetMs: number;
  isHost: boolean;
  canControl: boolean;
  socketId: string | null;
  localFileUrl: string | null;
  localFileName: string | null;
  localCinemaStream: MediaStream | null;
  remoteCinemaStream: MediaStream | null;
  streamRevision: number;
  showSourceInput: boolean;
  onCloseSourceInput: () => void;
  onSetMediaSource: (source: MediaSource) => void;
  onPlaybackUpdate: (payload: PlaybackUpdatePayload) => void;
  onPlaybackHeartbeat: (payload: {
    position: number;
    isPlaying: boolean;
    playbackRate: number;
  }) => void;
  onChooseFileClick: () => void;
  onStartScreenShare: () => void;
  onStopCinemaStream: () => void;
  onLocalFileStreamReady: (fileName: string, stream: MediaStream) => void;
}

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          playerVars?: Record<string, number | string>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
        BUFFERING: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;
function loadYouTubeIframeAPI(): Promise<void> {
  if (window.YT && window.YT.Player) {
    return Promise.resolve();
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      prevCallback?.();
      resolve();
    };
    const existingScript = document.querySelector('script[src*="youtube.com/iframe_api"]');
    if (!existingScript) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      document.head.appendChild(script);
    }
  });

  return ytApiPromise;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2];

export const VideoStage: React.FC<VideoStageProps> = ({
  mediaSource,
  playback,
  clockOffsetMs,
  isHost,
  canControl,
  socketId,
  localFileUrl,
  localFileName,
  localCinemaStream,
  remoteCinemaStream,
  streamRevision,
  showSourceInput,
  onCloseSourceInput,
  onSetMediaSource,
  onPlaybackUpdate,
  onPlaybackHeartbeat,
  onChooseFileClick,
  onStartScreenShare,
  onStopCinemaStream,
  onLocalFileStreamReady,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const webrtcVideoRef = useRef<HTMLVideoElement | null>(null);
  const ytContainerRef = useRef<HTMLDivElement | null>(null);
  const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const capturedFileUrlRef = useRef<string | null>(null);

  const [urlInput, setUrlInput] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [ytReady, setYtReady] = useState(false);

  const isLocalPresenter =
    (mediaSource.type === 'webrtc-file' || mediaSource.type === 'webrtc-screen') &&
    mediaSource.presenterId === socketId;

  const isLocalFileHostPlayer =
    mediaSource.type === 'webrtc-file' && isLocalPresenter && Boolean(localFileUrl);

  const isHtml5OrHlsPlayer =
    mediaSource.type === 'html5' || mediaSource.type === 'hls' || isLocalFileHostPlayer;

  const isWebRtcViewer =
    mediaSource.type === 'webrtc-screen' ||
    (mediaSource.type === 'webrtc-file' && !isLocalFileHostPlayer);

  const getExpectedPosition = useCallback(() => {
    if (!playback.isPlaying) return playback.position;
    const serverNow = Date.now() + clockOffsetMs;
    const elapsed = Math.max(0, (serverNow - playback.updatedAt) / 1000);
    return Math.max(0, playback.position + elapsed * playback.playbackRate);
  }, [playback, clockOffsetMs]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const toggleFullscreen = async () => {
    const el = stageRef.current;
    if (!el) return;
    try {
      if (!document.fullscreenElement) {
        await el.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch {
      // Ignore fullscreen rejection
    }
  };

  // YouTube setup
  useEffect(() => {
    if (mediaSource.type !== 'youtube' || !mediaSource.videoId) {
      if (ytPlayerRef.current) {
        ytPlayerRef.current.destroy();
        ytPlayerRef.current = null;
      }
      setYtReady(false);
      return;
    }

    let cancelled = false;
    setYtReady(false);
    setAutoplayBlocked(false);

    loadYouTubeIframeAPI().then(() => {
      if (cancelled || !ytContainerRef.current || !window.YT?.Player) return;

      ytContainerRef.current.innerHTML = '';
      const mountEl = document.createElement('div');
      mountEl.className = 'w-full h-full';
      ytContainerRef.current.appendChild(mountEl);

      const player = new window.YT.Player(mountEl, {
        videoId: mediaSource.videoId!,
        playerVars: {
          autoplay: 0,
          controls: 0,
          modestbranding: 1,
          rel: 0,
          playsinline: 1,
          disablekb: 1,
          iv_load_policy: 3,
        },
        events: {
          onReady: (ev) => {
            if (cancelled) return;
            ytPlayerRef.current = ev.target;
            setYtReady(true);
            setDuration(ev.target.getDuration() || 0);
            const expected = getExpectedPosition();
            if (expected > 0.3) {
              ev.target.seekTo(expected, true);
            }
            ev.target.setPlaybackRate(playback.playbackRate);
            if (playback.isPlaying) {
              ev.target.playVideo();
            }
          },
          onStateChange: (ev) => {
            if (cancelled) return;
            const dur = ev.target.getDuration();
            if (dur > 0) setDuration(dur);
            if (ev.data === 1) {
              setAutoplayBlocked(false);
            }
          },
        },
      });

      ytPlayerRef.current = player;
    });

    return () => {
      cancelled = true;
      if (ytPlayerRef.current) {
        try {
          ytPlayerRef.current.destroy();
        } catch {
          // ignore
        }
        ytPlayerRef.current = null;
      }
      setYtReady(false);
    };
  }, [mediaSource.type, mediaSource.videoId]);

  // HTML5 / HLS / Local File playback binding
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !isHtml5OrHlsPlayer) {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      return;
    }

    setAutoplayBlocked(false);
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    if (isLocalFileHostPlayer && localFileUrl) {
      video.src = localFileUrl;
      video.load();
    } else if (mediaSource.type === 'hls' && mediaSource.url) {
      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: true,
        });
        hls.loadSource(mediaSource.url);
        hls.attachMedia(video);
        hlsRef.current = hls;
      } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = mediaSource.url;
      }
    } else if (mediaSource.type === 'html5' && mediaSource.url) {
      video.src = mediaSource.url;
      video.load();
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [isHtml5OrHlsPlayer, isLocalFileHostPlayer, localFileUrl, mediaSource.type, mediaSource.url]);

  const handleLocalFileLoadedData = useCallback(async () => {
    if (!isLocalFileHostPlayer || !localFileUrl || !localFileName) return;
    if (capturedFileUrlRef.current === localFileUrl) return;
    const video = videoRef.current as
      | (HTMLVideoElement & {
          captureStream?: (fps?: number) => MediaStream;
          mozCaptureStream?: (fps?: number) => MediaStream;
        })
      | null;
    if (!video) return;

    const captureFn = video.captureStream || video.mozCaptureStream;
    if (typeof captureFn !== 'function') {
      return;
    }
    capturedFileUrlRef.current = localFileUrl;
    try {
      video.muted = false;
      try {
        await video.play();
        setAutoplayBlocked(false);
      } catch (playErr) {
        console.warn('[Zarko Studio Local File Autoplay Blocked] Retrying muted:', playErr);
        video.muted = true;
        setAutoplayBlocked(true);
        await video.play().catch(() => {});
      }
      const stream = captureFn.call(video, 60);
      onLocalFileStreamReady(localFileName, stream);
    } catch (err) {
      capturedFileUrlRef.current = null;
      console.error('[Zarko Studio Local File Capture Error]', err);
    }
  }, [isLocalFileHostPlayer, localFileUrl, localFileName, onLocalFileStreamReady]);

  // WebRTC Cinema Stream binding (remote screen share / streamed file kept unmuted with autoPlay + playsInline, retrying muted if autoplay is blocked)
  useEffect(() => {
    const el = webrtcVideoRef.current;
    if (!el || !isWebRtcViewer) return;

    const streamToPlay = isLocalPresenter ? localCinemaStream : remoteCinemaStream;
    if (!streamToPlay) {
      el.srcObject = null;
      return;
    }

    let cancelled = false;
    if (el.srcObject !== streamToPlay) {
      el.srcObject = streamToPlay;
    }

    const tryPlay = async () => {
      if (cancelled) return;
      el.muted = isLocalPresenter;
      try {
        await el.play();
        if (!cancelled && !isLocalPresenter) {
          setAutoplayBlocked(false);
        }
      } catch (err) {
        console.warn('[Zarko Studio Remote Screen Play Blocked] Retrying muted:', err);
        if (!isLocalPresenter && !cancelled) {
          el.muted = true;
          setAutoplayBlocked(true);
          try {
            await el.play();
          } catch (mutedErr) {
            console.error('[Zarko Studio Remote Screen Muted Play Error]', mutedErr);
          }
        }
      }
    };

    tryPlay();

    const handleTrackChange = () => {
      tryPlay();
    };
    const trackCleanup: Array<() => void> = [];
    const bindTrackEvents = (track: MediaStreamTrack) => {
      const onUnmute = () => tryPlay();
      track.addEventListener('unmute', onUnmute);
      trackCleanup.push(() => track.removeEventListener('unmute', onUnmute));
    };
    streamToPlay.getTracks().forEach(bindTrackEvents);

    const handleAddTrack = (ev: MediaStreamTrackEvent) => {
      bindTrackEvents(ev.track);
      tryPlay();
    };
    const handleElementReady = () => {
      if (el.paused) {
        tryPlay();
      }
    };
    streamToPlay.addEventListener('addtrack', handleAddTrack);
    streamToPlay.addEventListener('removetrack', handleTrackChange);
    el.addEventListener('loadedmetadata', handleElementReady);
    el.addEventListener('canplay', handleElementReady);

    let audioCheckTimer: ReturnType<typeof setTimeout> | undefined;
    if (!isLocalPresenter) {
      audioCheckTimer = setTimeout(() => {
        if (streamToPlay.getAudioTracks().length === 0) {
          console.error(
            '[Zarko Studio Screen Audio Error] Remote screen/file stream arrived with no audio track.'
          );
        }
      }, 2500);
    }

    return () => {
      cancelled = true;
      streamToPlay.removeEventListener('addtrack', handleAddTrack);
      streamToPlay.removeEventListener('removetrack', handleTrackChange);
      el.removeEventListener('loadedmetadata', handleElementReady);
      el.removeEventListener('canplay', handleElementReady);
      trackCleanup.forEach((fn) => fn());
      if (audioCheckTimer) clearTimeout(audioCheckTimer);
    };
  }, [isWebRtcViewer, isLocalPresenter, localCinemaStream, remoteCinemaStream, streamRevision]);

  // Automatic drift correction & sync
  useEffect(() => {
    if (!isHtml5OrHlsPlayer && mediaSource.type !== 'youtube') return;

    const applySync = () => {
      const expectedPos = getExpectedPosition();

      if (mediaSource.type === 'youtube' && ytPlayerRef.current && ytReady) {
        const yt = ytPlayerRef.current;
        const playerState = yt.getPlayerState?.();
        const actual = yt.getCurrentTime?.() || 0;
        const dur = yt.getDuration?.() || 0;
        setCurrentTime(actual);
        if (dur > 0) setDuration(dur);

        yt.setPlaybackRate?.(playback.playbackRate);

        const drift = Math.abs(actual - expectedPos);
        if (drift > 1.2) {
          yt.seekTo?.(expectedPos, true);
        }

        if (playback.isPlaying && playerState !== 1 && playerState !== 3) {
          yt.playVideo?.();
        } else if (!playback.isPlaying && playerState === 1) {
          yt.pauseVideo?.();
        }
        return;
      }

      const video = videoRef.current;
      if (isHtml5OrHlsPlayer && video) {
        if (Number.isFinite(video.duration) && video.duration > 0) {
          setDuration(video.duration);
        }
        setCurrentTime(video.currentTime || 0);

        const diff = expectedPos - (video.currentTime || 0);
        const absDiff = Math.abs(diff);

        if (absDiff >= 1.2) {
          video.currentTime = expectedPos;
          video.playbackRate = playback.playbackRate;
        } else if (playback.isPlaying && absDiff > 0.35) {
          const nudge = diff > 0 ? 1.05 : 0.95;
          video.playbackRate = Math.min(2, Math.max(0.5, playback.playbackRate * nudge));
        } else if (Math.abs(video.playbackRate - playback.playbackRate) > 0.01) {
          video.playbackRate = playback.playbackRate;
        }

        if (playback.isPlaying && video.paused) {
          video.play().catch(() => {
            setAutoplayBlocked(true);
          });
        } else if (!playback.isPlaying && !video.paused) {
          video.pause();
        }
      }
    };

    applySync();
    const interval = setInterval(applySync, 1500);
    return () => clearInterval(interval);
  }, [
    isHtml5OrHlsPlayer,
    mediaSource.type,
    playback,
    ytReady,
    getExpectedPosition,
  ]);

  // Host periodic heartbeat
  useEffect(() => {
    if (!isHost) return;
    if (!isHtml5OrHlsPlayer && mediaSource.type !== 'youtube') return;

    const timer = setInterval(() => {
      let pos = 0;
      let playing = playback.isPlaying;
      if (mediaSource.type === 'youtube' && ytPlayerRef.current && ytReady) {
        pos = ytPlayerRef.current.getCurrentTime?.() || 0;
        playing = ytPlayerRef.current.getPlayerState?.() === 1;
      } else if (videoRef.current) {
        pos = videoRef.current.currentTime || 0;
        playing = !videoRef.current.paused;
      }
      if (playing) {
        onPlaybackHeartbeat({
          position: pos,
          isPlaying: playing,
          playbackRate: playback.playbackRate,
        });
      }
    }, 3000);

    return () => clearInterval(timer);
  }, [isHost, isHtml5OrHlsPlayer, mediaSource.type, playback.isPlaying, playback.playbackRate, ytReady, onPlaybackHeartbeat]);

  // Smooth local timecode UI ticker
  useEffect(() => {
    if (!playback.isPlaying) return;
    const timer = setInterval(() => {
      if (mediaSource.type === 'youtube' && ytPlayerRef.current && ytReady) {
        setCurrentTime(ytPlayerRef.current.getCurrentTime?.() || 0);
      } else if (videoRef.current) {
        setCurrentTime(videoRef.current.currentTime || 0);
      }
    }, 350);
    return () => clearInterval(timer);
  }, [playback.isPlaying, mediaSource.type, ytReady]);

  const handleLoadUrl = (e: React.FormEvent) => {
    e.preventDefault();
    setUrlError(null);
    const parsed = parseVideoUrl(urlInput);
    if (!parsed) {
      setUrlError('Enter a valid http(s) YouTube, MP4, WebM, HLS (.m3u8), or embed link.');
      return;
    }
    capturedFileUrlRef.current = null;
    onSetMediaSource(parsed);
    setUrlInput('');
    onCloseSourceInput();
  };

  const handlePlayPause = () => {
    if (!canControl) return;
    const pos =
      mediaSource.type === 'youtube' && ytPlayerRef.current
        ? ytPlayerRef.current.getCurrentTime?.() || currentTime
        : videoRef.current?.currentTime ?? currentTime;
    onPlaybackUpdate({
      isPlaying: !playback.isPlaying,
      position: pos,
    });
  };

  const handleSeek = (nextPos: number) => {
    if (!canControl) return;
    setCurrentTime(nextPos);
    if (mediaSource.type === 'youtube' && ytPlayerRef.current) {
      ytPlayerRef.current.seekTo?.(nextPos, true);
    } else if (videoRef.current) {
      videoRef.current.currentTime = nextPos;
    }
    onPlaybackUpdate({ position: nextPos });
  };

  const handleRateChange = (rate: number) => {
    if (!canControl) return;
    onPlaybackUpdate({
      playbackRate: rate,
      position: getExpectedPosition(),
    });
  };

  const handleResumeAutoplay = () => {
    setAutoplayBlocked(false);
    if (videoRef.current) {
      videoRef.current.muted = false;
      videoRef.current.play().catch(() => {});
    }
    if (webrtcVideoRef.current) {
      webrtcVideoRef.current.muted = isLocalPresenter;
      webrtcVideoRef.current.play().catch(() => {});
    }
    if (ytPlayerRef.current) {
      ytPlayerRef.current.playVideo();
    }
  };

  const showTransportBar = isHtml5OrHlsPlayer || mediaSource.type === 'youtube';

  return (
    <div
      ref={stageRef}
      className="relative flex-1 w-full h-full min-h-0 rounded-3xl glossy-surface border border-[#0D0D0D]/40 flex flex-col overflow-hidden select-none text-[#CBCFCD]"
    >
      {/* Collapsible URL Paste Bar */}
      {showSourceInput && canControl && (
        <div className="z-30 w-full bg-[#2A2D2C]/95 border-b border-[#CBCFCD]/15 px-4 py-3">
          <form
            onSubmit={handleLoadUrl}
            className="max-w-3xl mx-auto flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5"
          >
            <div className="relative flex-1">
              <Link2 className="w-4 h-4 text-[#CBCFCD]/60 absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={urlInput}
                onChange={(e) => {
                  setUrlInput(e.target.value);
                  if (urlError) setUrlError(null);
                }}
                placeholder="Paste YouTube, .mp4, .webm, .m3u8, or embed link..."
                autoFocus
                className="w-full pl-11 pr-4 py-2.5 rounded-full bg-[#0D0D0D]/70 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/45 focus:outline-none focus:border-[#CBCFCD]/70"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                className="px-6 py-2.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-colors whitespace-nowrap min-h-[40px]"
              >
                Load Video
              </button>
              <button
                type="button"
                onClick={onCloseSourceInput}
                aria-label="Close source input"
                className="p-2.5 rounded-full bg-transparent hover:bg-[#CBCFCD]/10 border border-[#CBCFCD]/25 text-[#CBCFCD] transition-colors min-h-[40px] min-w-[40px] flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </form>
          {urlError && (
            <p className="max-w-3xl mx-auto mt-2 text-xs text-[#F2644E]">{urlError}</p>
          )}
        </div>
      )}

      {/* Main Screening Viewport */}
      <div className="relative flex-1 min-h-0 w-full flex items-center justify-center bg-[#0D0D0D]/40">
        {/* State 1: No Video Loaded */}
        {mediaSource.type === 'none' && (
          <div className="w-full max-w-xl mx-auto px-5 py-6 text-center">
            <div className="rounded-3xl bg-[#2A2D2C]/90 border border-[#CBCFCD]/15 p-6 sm:p-9 shadow-2xl">
              <h2 className="font-display text-lg sm:text-2xl font-bold uppercase tracking-tight text-[#CBCFCD]">
                {canControl ? 'READY TO SCREEN' : 'SCREENING ROOM'}
              </h2>
              <p className="mt-2.5 text-sm font-light text-[#CBCFCD]/75">
                {canControl
                  ? 'Paste a video link, stream a local file from your device, or share a browser tab with audio.'
                  : 'Waiting for the host to start a video, file stream, or screen share.'}
              </p>

              {canControl && (
                <>
                  <form onSubmit={handleLoadUrl} className="mt-6 flex flex-col sm:flex-row gap-2.5">
                    <input
                      type="text"
                      value={urlInput}
                      onChange={(e) => {
                        setUrlInput(e.target.value);
                        if (urlError) setUrlError(null);
                      }}
                      placeholder="Paste YouTube, MP4, WebM, HLS (.m3u8), or embed URL"
                      className="flex-1 px-4 py-3 rounded-full bg-[#0D0D0D]/70 border border-[#CBCFCD]/20 text-sm text-[#CBCFCD] placeholder:text-[#CBCFCD]/40 focus:outline-none focus:border-[#CBCFCD]/70"
                    />
                    <button
                      type="submit"
                      className="px-6 py-3 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-sm font-medium text-[#CBCFCD] transition-colors whitespace-nowrap min-h-[46px]"
                    >
                      Play Link
                    </button>
                  </form>
                  {urlError && (
                    <p className="mt-2.5 text-xs text-[#F2644E] text-left px-2">{urlError}</p>
                  )}

                  <div className="mt-6 pt-6 border-t border-[#CBCFCD]/15 flex flex-col sm:flex-row items-center justify-center gap-3">
                    <button
                      type="button"
                      onClick={onChooseFileClick}
                      className="w-full sm:flex-1 inline-flex items-center justify-center gap-2 px-5 py-3 rounded-full bg-transparent hover:bg-[#CBCFCD]/10 border border-[#CBCFCD]/30 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[46px]"
                    >
                      <FileVideo className="w-4 h-4" />
                      <span>Choose File</span>
                    </button>

                    <div className="w-full sm:flex-1 flex flex-col items-center">
                      <button
                        type="button"
                        onClick={onStartScreenShare}
                        className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[46px]"
                      >
                        <MonitorUp className="w-4 h-4" />
                        <span>Share Screen</span>
                      </button>
                      <span className="mt-1.5 h-[2px] w-14 rounded-full coral-glow-strip" aria-hidden="true" />
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* State 2: YouTube Synced Player */}
        {mediaSource.type === 'youtube' && (
          <div className="relative w-full h-full flex items-center justify-center bg-[#0D0D0D]">
            <div ref={ytContainerRef} className="w-full h-full pointer-events-none" />
            <div
              onClick={canControl ? handlePlayPause : undefined}
              className={`absolute inset-0 ${canControl ? 'cursor-pointer' : 'cursor-default'}`}
            />
          </div>
        )}

        {/* State 3: HTML5 / HLS / Local File Presenter Player */}
        {isHtml5OrHlsPlayer && (
          <video
            ref={videoRef}
            playsInline
            onLoadedData={handleLocalFileLoadedData}
            onClick={canControl ? handlePlayPause : undefined}
            className="w-full h-full object-contain bg-[#0D0D0D]"
          />
        )}

        {/* State 4: WebRTC Stream (Screen Share or Streamed Local File for Guests) */}
        {isWebRtcViewer && (
          <div className="relative w-full h-full flex items-center justify-center bg-[#0D0D0D]">
            <video
              ref={webrtcVideoRef}
              autoPlay
              playsInline
              className="w-full h-full object-contain bg-[#0D0D0D]"
            />
            {!remoteCinemaStream && !isLocalPresenter && (
              <div className="absolute inset-0 flex items-center justify-center bg-[#0D0D0D]/85">
                <p className="text-sm font-light text-[#CBCFCD]/80">
                  Connecting to {mediaSource.presenterName || 'host'}&apos;s live stream...
                </p>
              </div>
            )}
            {isLocalPresenter && mediaSource.type === 'webrtc-screen' && (
              <div className="absolute top-4 left-4 flex items-center gap-3 px-4 py-2 rounded-full glossy-surface border border-[#CBCFCD]/20 text-xs text-[#CBCFCD]">
                <span className="w-2 h-2 rounded-full coral-glow-dot" aria-hidden="true" />
                <span>Sharing screen live</span>
                <button
                  type="button"
                  onClick={onStopCinemaStream}
                  className="px-3 py-1 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 transition-colors"
                >
                  Stop
                </button>
              </div>
            )}
          </div>
        )}

        {/* State 5: Embeddable Iframe Player */}
        {mediaSource.type === 'iframe' && mediaSource.url && (
          <iframe
            src={mediaSource.url}
            title={mediaSource.title || 'Embedded Video'}
            allow="autoplay; fullscreen; encrypted-media; picture-in-picture"
            allowFullScreen
            className="w-full h-full border-0 bg-[#0D0D0D]"
          />
        )}

        {/* Browser Autoplay Gesture Fallback */}
        {autoplayBlocked && (
          <div
            className={`absolute z-20 flex items-center justify-center ${
              isWebRtcViewer && remoteCinemaStream
                ? 'bottom-4 inset-x-0 pointer-events-none'
                : 'inset-0 bg-[#0D0D0D]/80'
            }`}
          >
            <button
              type="button"
              onClick={handleResumeAutoplay}
              className="pointer-events-auto inline-flex items-center gap-2.5 px-6 py-3.5 rounded-full glossy-black-btn border border-[#CBCFCD]/25 text-sm font-medium text-[#CBCFCD] shadow-xl transition-transform hover:scale-[1.02]"
            >
              <Volume2 className="w-4 h-4 text-[#F2644E]" />
              <span>Tap to sync playback &amp; audio</span>
            </button>
          </div>
        )}
      </div>

      {/* Synced Cinema Transport Bar */}
      {showTransportBar && (
        <div className="z-20 w-full bg-[#2A2D2C]/95 border-t border-[#CBCFCD]/15 px-3 sm:px-5 py-2.5 flex items-center gap-3">
          <button
            type="button"
            onClick={handlePlayPause}
            disabled={!canControl}
            aria-label={playback.isPlaying ? 'Pause' : 'Play'}
            className={`w-9 h-9 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0 ${
              !canControl ? 'opacity-45 cursor-not-allowed' : ''
            }`}
          >
            {playback.isPlaying ? (
              <Pause className="w-4 h-4" />
            ) : (
              <Play className="w-4 h-4" />
            )}
          </button>

          <span className="text-xs font-mono-tabular text-[#CBCFCD]/90 whitespace-nowrap shrink-0">
            {formatTime(currentTime)} / {formatTime(duration)}
          </span>

          <input
            type="range"
            min={0}
            max={duration > 0 ? duration : 100}
            step={0.5}
            value={Math.min(currentTime, duration > 0 ? duration : 100)}
            disabled={!canControl || duration <= 0}
            onChange={(e) => handleSeek(Number(e.target.value))}
            aria-label="Seek video"
            className={`zarko-range flex-1 min-w-[80px] ${
              !canControl ? 'opacity-50 cursor-not-allowed' : ''
            }`}
          />

          <select
            value={playback.playbackRate}
            disabled={!canControl}
            onChange={(e) => handleRateChange(Number(e.target.value))}
            aria-label="Playback speed"
            className={`px-3 py-1.5 rounded-full bg-[#0D0D0D] border border-[#CBCFCD]/20 text-xs font-mono-tabular text-[#CBCFCD] focus:outline-none shrink-0 ${
              !canControl ? 'opacity-50 cursor-not-allowed' : ''
            }`}
          >
            {SPEED_OPTIONS.map((rate) => (
              <option key={rate} value={rate} className="bg-[#2A2D2C] text-[#CBCFCD]">
                {rate}x
              </option>
            ))}
          </select>

          {!canControl && (
            <span className="hidden md:inline text-xs font-light text-[#CBCFCD]/65 whitespace-nowrap shrink-0">
              Host controls playback
            </span>
          )}

          {canControl && isLocalFileHostPlayer && (
            <button
              type="button"
              onClick={onStopCinemaStream}
              className="px-3.5 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs text-[#CBCFCD] whitespace-nowrap shrink-0"
            >
              End Stream
            </button>
          )}

          <button
            type="button"
            onClick={toggleFullscreen}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
            className="w-9 h-9 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors shrink-0"
          >
            {isFullscreen ? (
              <Minimize className="w-4 h-4" />
            ) : (
              <Maximize className="w-4 h-4" />
            )}
          </button>
        </div>
      )}

      {/* Fullscreen bar for WebRTC Viewer or Embed */}
      {(isWebRtcViewer || mediaSource.type === 'iframe') && (
        <div className="z-20 w-full bg-[#2A2D2C]/95 border-t border-[#CBCFCD]/15 px-4 py-2.5 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-1.5 h-1.5 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
            <span className="text-xs font-light text-[#CBCFCD]/85 truncate">
              {mediaSource.type === 'webrtc-screen'
                ? `Live screen share from ${mediaSource.presenterName || 'Host'}`
                : mediaSource.type === 'webrtc-file'
                  ? `Streaming "${mediaSource.title || 'video'}" from ${mediaSource.presenterName || 'Host'}`
                  : `Embedded · ${mediaSource.title || 'Player'}`}
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {canControl && (
              <button
                type="button"
                onClick={() => onSetMediaSource({ type: 'none' })}
                className="px-3.5 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 text-xs text-[#CBCFCD] transition-colors"
              >
                Clear
              </button>
            )}
            <button
              type="button"
              onClick={toggleFullscreen}
              aria-label={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
              className="w-8 h-8 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/80 border border-[#CBCFCD]/20 flex items-center justify-center text-[#CBCFCD] transition-colors"
            >
              {isFullscreen ? (
                <Minimize className="w-4 h-4" />
              ) : (
                <Maximize className="w-4 h-4" />
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
