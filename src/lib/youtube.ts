const YOUTUBE_ID_REGEX = /^[a-zA-Z0-9_-]{11}$/;

export function extractYouTubeVideoId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  // Support bare 11-char video ID if pasted directly
  if (YOUTUBE_ID_REGEX.test(trimmed)) {
    return trimmed;
  }

  let normalized = trimmed;
  if (!/^https?:\/\//i.test(normalized)) {
    normalized = `https://${normalized}`;
  }

  let url: URL;
  try {
    url = new URL(normalized);
  } catch {
    return null;
  }

  const host = url.hostname.toLowerCase().replace(/^www\./, '');

  // youtu.be/<id>?si=...
  if (host === 'youtu.be') {
    const candidate = url.pathname.split('/').filter(Boolean)[0] || '';
    return YOUTUBE_ID_REGEX.test(candidate) ? candidate : null;
  }

  const isYouTubeHost =
    host === 'youtube.com' ||
    host === 'm.youtube.com' ||
    host === 'music.youtube.com' ||
    host === 'youtube-nocookie.com' ||
    host.endsWith('.youtube.com');

  if (!isYouTubeHost) {
    return null;
  }

  // youtube.com/watch?v=<id> (and attribution_link/other query wrappers)
  const vParam = url.searchParams.get('v');
  if (vParam && YOUTUBE_ID_REGEX.test(vParam)) {
    return vParam;
  }

  // Path-based formats: /shorts/<id>, /embed/<id>, /live/<id>, /v/<id>
  const segments = url.pathname.split('/').filter(Boolean);
  if (
    segments.length >= 2 &&
    (segments[0] === 'shorts' ||
      segments[0] === 'embed' ||
      segments[0] === 'live' ||
      segments[0] === 'v')
  ) {
    const candidate = segments[1];
    if (YOUTUBE_ID_REGEX.test(candidate)) {
      return candidate;
    }
  }

  return null;
}

export interface YTCaptionTrack {
  languageCode: string;
  languageName?: string;
  displayName?: string;
}

export interface YTPlayerInstance {
  destroy: () => void;
  loadVideoById: (videoId: string, startSeconds?: number) => void;
  cueVideoById: (videoId: string, startSeconds?: number) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  seekTo: (seconds: number, allowSeekAhead: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  getPlaybackRate: () => number;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  getVideoData: () => { video_id?: string; title?: string; author?: string } | undefined;
  mute: () => void;
  unMute: () => void;
  isMuted: () => boolean;
  setVolume: (volume: number) => void;
  getVolume: () => number;
  getAvailableQualityLevels?: () => string[];
  getPlaybackQuality?: () => string;
  setPlaybackQuality?: (suggestedQuality: string) => void;
  getOptions?: (module?: string) => string[];
  getOption?: (module: string, option: string) => unknown;
  setOption?: (module: string, option: string, value: unknown) => void;
  loadModule?: (module: string) => void;
  unloadModule?: (module: string) => void;
}

export interface YTNamespace {
  Player: new (
    element: HTMLElement | string,
    options: {
      height?: string | number;
      width?: string | number;
      videoId?: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: (event: { target: YTPlayerInstance }) => void;
        onStateChange?: (event: { target: YTPlayerInstance; data: number }) => void;
        onPlaybackRateChange?: (event: { target: YTPlayerInstance; data: number }) => void;
        onPlaybackQualityChange?: (event: { target: YTPlayerInstance; data: string }) => void;
        onApiChange?: (event: { target: YTPlayerInstance }) => void;
        onError?: (event: { target: YTPlayerInstance; data: number }) => void;
      };
    }
  ) => YTPlayerInstance;
  PlayerState: {
    UNSTARTED: number;
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<YTNamespace> | null = null;

export function loadYouTubeIframeApi(): Promise<YTNamespace> {
  if (typeof window === 'undefined') {
    return Promise.reject(new Error('YouTube Player API requires a browser environment.'));
  }

  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve(window.YT);
  }

  if (ytApiPromise) {
    return ytApiPromise;
  }

  ytApiPromise = new Promise<YTNamespace>((resolve, reject) => {
    const existingReady = window.onYouTubeIframeAPIReady;

    window.onYouTubeIframeAPIReady = () => {
      try {
        if (typeof existingReady === 'function') {
          existingReady();
        }
      } catch {
        // ignore previous callback errors
      }
      if (window.YT && typeof window.YT.Player === 'function') {
        resolve(window.YT);
      } else {
        ytApiPromise = null;
        reject(new Error('YouTube API failed to initialize.'));
      }
    };

    const existingScript = document.querySelector<HTMLScriptElement>(
      'script[src="https://www.youtube.com/iframe_api"]'
    );
    if (existingScript) {
      return;
    }

    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.async = true;
    script.onerror = () => {
      ytApiPromise = null;
      reject(new Error('Unable to load YouTube Player API.'));
    };
    document.head.appendChild(script);
  });

  return ytApiPromise;
}
