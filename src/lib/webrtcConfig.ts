import type { QualityPreset } from '../../shared/types';

export interface QualityProfile {
  id: QualityPreset;
  label: string;
  shortLabel: string;
  width: number;
  height: number;
  maxBitrateBps: number;
  maxFramerate: number;
  description: string;
}

export const QUALITY_PROFILES: Record<QualityPreset, QualityProfile> = {
  auto: {
    id: 'auto',
    label: 'Auto (Adaptive)',
    shortLabel: 'Auto',
    width: 1920,
    height: 1080,
    maxBitrateBps: 6_000_000,
    maxFramerate: 60,
    description: 'Adapts resolution and bitrate to current network conditions',
  },
  '720p': {
    id: '720p',
    label: '720p HD · 60 fps',
    shortLabel: '720p',
    width: 1280,
    height: 720,
    maxBitrateBps: 3_500_000,
    maxFramerate: 60,
    description: 'Smooth playback on modest connections (~4 Mbps)',
  },
  '1080p': {
    id: '1080p',
    label: '1080p Full HD · 60 fps',
    shortLabel: '1080p',
    width: 1920,
    height: 1080,
    maxBitrateBps: 8_000_000,
    maxFramerate: 60,
    description: 'Crisp full HD streaming (~8–10 Mbps)',
  },
  '1440p': {
    id: '1440p',
    label: '2K (1440p) · 60 fps',
    shortLabel: '2K',
    width: 2560,
    height: 1440,
    maxBitrateBps: 18_000_000,
    maxFramerate: 60,
    description: 'High detail; requires fast connection (~25 Mbps)',
  },
  '2160p': {
    id: '2160p',
    label: '4K (2160p) · 60 fps',
    shortLabel: '4K',
    width: 3840,
    height: 2160,
    maxBitrateBps: 30_000_000,
    maxFramerate: 60,
    description: 'Ultra HD; requires ~25–30 Mbps upload & download',
  },
};

export const QUALITY_ORDER: QualityPreset[] = ['auto', '720p', '1080p', '1440p', '2160p'];

/**
 * Default STUN servers for WebRTC NAT traversal.
 *
 * IMPORTANT FOR PRODUCTION DEPLOYMENTS ACROSS DIFFERENT NETWORKS:
 * Configure a TURN server in your server environment variables:
 *   TURN_SERVER_URL=turn:your-turn-host:3478
 *   TURN_USERNAME=your-username
 *   TURN_CREDENTIAL=your-password
 * The backend exposes configured STUN/TURN entries via GET /api/ice-servers.
 */
export const DEFAULT_ICE_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
];

export async function fetchIceServers(): Promise<{
  iceServers: RTCIceServer[];
  turnConfigured: boolean;
}> {
  try {
    const res = await fetch('/api/ice-servers');
    if (!res.ok) {
      return { iceServers: DEFAULT_ICE_SERVERS, turnConfigured: false };
    }
    const data = await res.json();
    if (Array.isArray(data.iceServers) && data.iceServers.length > 0) {
      return {
        iceServers: data.iceServers,
        turnConfigured: Boolean(data.turnConfigured),
      };
    }
  } catch {
    // Fallback to default STUN servers
  }
  return { iceServers: DEFAULT_ICE_SERVERS, turnConfigured: false };
}

export function getDisplayMediaConstraints(preset: QualityPreset): DisplayMediaStreamOptions {
  const profile = QUALITY_PROFILES[preset];
  return {
    video: {
      width: { ideal: profile.width, max: profile.width },
      height: { ideal: profile.height, max: profile.height },
      frameRate: { ideal: profile.maxFramerate, max: profile.maxFramerate },
    },
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  };
}

export async function applyCinemaSenderQuality(
  sender: RTCRtpSender,
  preset: QualityPreset,
  autoScaleOverride?: { maxBitrateBps: number; scaleDownBy: number }
): Promise<void> {
  if (!sender.track || sender.track.kind !== 'video') return;

  const profile = QUALITY_PROFILES[preset];

  // Try updating capture constraints on the video track when supported (e.g. screen capture)
  try {
    const settings = sender.track.getSettings?.();
    if (settings && typeof sender.track.applyConstraints === 'function') {
      const targetWidth = autoScaleOverride
        ? Math.round(profile.width / autoScaleOverride.scaleDownBy)
        : profile.width;
      const targetHeight = autoScaleOverride
        ? Math.round(profile.height / autoScaleOverride.scaleDownBy)
        : profile.height;
      await sender.track.applyConstraints({
        width: { ideal: targetWidth },
        height: { ideal: targetHeight },
        frameRate: { ideal: profile.maxFramerate, max: profile.maxFramerate },
      });
    }
  } catch {
    // Some capture tracks (like canvas/video captureStream) ignore applyConstraints; sender params still apply.
  }

  // Apply WebRTC encoding parameters (bitrate, framerate, resolution scaling)
  try {
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) {
      params.encodings = [{}];
    }

    const maxBitrate = autoScaleOverride?.maxBitrateBps ?? profile.maxBitrateBps;
    const scaleResolutionDownBy = autoScaleOverride?.scaleDownBy ?? 1;

    params.encodings = params.encodings.map((enc) => ({
      ...enc,
      maxBitrate,
      maxFramerate: profile.maxFramerate,
      scaleResolutionDownBy,
    }));

    params.degradationPreference =
      preset === 'auto' ? 'balanced' : 'maintain-resolution';

    await sender.setParameters(params);
  } catch {
    // Browser may restrict parameter updates prior to negotiation completion
  }
}
