import type { IceConfigSummary, QualityPreset } from '../../shared/types';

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

const GOOGLE_STUN_SERVERS: RTCIceServer[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const KNOWN_VITE_ENV_KEYS = [
  'VITE_FIREBASE_API_KEY',
  'VITE_FIREBASE_AUTH_DOMAIN',
  'VITE_FIREBASE_PROJECT_ID',
  'VITE_FIREBASE_STORAGE_BUCKET',
  'VITE_FIREBASE_MESSAGING_SENDER_ID',
  'VITE_FIREBASE_APP_ID',
  'VITE_METERED_TURN_URL',
  'VITE_METERED_TURN_URLS',
  'VITE_METERED_TURN_USERNAME',
  'VITE_METERED_TURN_CREDENTIAL',
  'VITE_METERED_TURN_PASSWORD',
  'VITE_METERED_DOMAIN',
  'VITE_METERED_API_KEY',
  'VITE_TURN_URL',
  'VITE_TURN_USERNAME',
  'VITE_TURN_CREDENTIAL',
  'TURN_SERVER_URL',
  'TURN_USERNAME',
  'TURN_CREDENTIAL',
] as const;

function readRuntimeViteEnv(key: string): string {
  const winEnv = (
    typeof window !== 'undefined'
      ? (window as unknown as { __ENV__?: Record<string, unknown> }).__ENV__
      : undefined
  );
  const fromWin = winEnv && typeof winEnv[key] === 'string' ? (winEnv[key] as string).trim() : '';
  if (fromWin) return fromWin;

  const envObj = import.meta.env as unknown as Record<string, unknown>;
  const raw = envObj?.[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function parseTurnUrls(rawUrl: string): string[] {
  if (!rawUrl) return [];
  return rawUrl
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function buildStaticTurnServers(): RTCIceServer[] {
  const rawUrls =
    readRuntimeViteEnv('VITE_METERED_TURN_URLS') ||
    readRuntimeViteEnv('VITE_METERED_TURN_URL') ||
    readRuntimeViteEnv('VITE_TURN_URLS') ||
    readRuntimeViteEnv('VITE_TURN_URL') ||
    readRuntimeViteEnv('TURN_SERVER_URL');

  const username =
    readRuntimeViteEnv('VITE_METERED_TURN_USERNAME') ||
    readRuntimeViteEnv('VITE_TURN_USERNAME') ||
    readRuntimeViteEnv('TURN_USERNAME');
  const credential =
    readRuntimeViteEnv('VITE_METERED_TURN_CREDENTIAL') ||
    readRuntimeViteEnv('VITE_METERED_TURN_PASSWORD') ||
    readRuntimeViteEnv('VITE_TURN_CREDENTIAL') ||
    readRuntimeViteEnv('VITE_TURN_PASSWORD') ||
    readRuntimeViteEnv('TURN_CREDENTIAL');

  const urls = parseTurnUrls(rawUrls);
  if (urls.length === 0) return [];

  return urls.map((url) => ({
    urls: url,
    ...(username ? { username } : {}),
    ...(credential ? { credential } : {}),
  }));
}

export function getViteEnvFlags(): Array<{ name: string; defined: boolean }> {
  const envObj = import.meta.env as unknown as Record<string, unknown>;
  const dynamicViteKeys = Object.keys(envObj || {}).filter((k) => k.startsWith('VITE_') || k.startsWith('TURN_'));
  const allKeys = Array.from(new Set([...KNOWN_VITE_ENV_KEYS, ...dynamicViteKeys]));
  return allKeys.map((name) => ({
    name,
    defined: readRuntimeViteEnv(name).length > 0,
  }));
}

export function summarizeIceServers(servers: RTCIceServer[]): IceConfigSummary {
  let stunCount = 0;
  let turnCount = 0;
  let hasTurnUsername = false;
  let hasTurnCredential = false;

  for (const server of servers) {
    const urlList = Array.isArray(server.urls) ? server.urls : [server.urls];
    for (const u of urlList) {
      const lower = String(u || '').toLowerCase();
      if (lower.startsWith('turn:') || lower.startsWith('turns:')) {
        turnCount += 1;
        if (typeof server.username === 'string' && server.username.trim().length > 0) {
          hasTurnUsername = true;
        }
        if (typeof server.credential === 'string' && server.credential.trim().length > 0) {
          hasTurnCredential = true;
        }
      } else if (lower.startsWith('stun:') || lower.startsWith('stuns:')) {
        stunCount += 1;
      }
    }
  }

  let turnWarning: string | null = null;
  if (turnCount === 0) {
    turnWarning =
      'WARNING: No TURN server configured. Mobile/cellular or symmetric NAT peers will show black video / no audio.';
  } else if (!hasTurnUsername || !hasTurnCredential) {
    turnWarning =
      'WARNING: TURN URL loaded but TURN username or credential is missing. Relay connections may fail.';
  }

  return {
    stunCount,
    turnCount,
    hasTurnUsername,
    hasTurnCredential,
    turnWarning,
    viteEnvFlags: getViteEnvFlags(),
  };
}

export const ICE_SERVERS: RTCIceServer[] = [
  ...GOOGLE_STUN_SERVERS,
  ...buildStaticTurnServers(),
];

export async function resolveIceServers(): Promise<{
  iceServers: RTCIceServer[];
  summary: IceConfigSummary;
  note?: string;
}> {
  const baseServers: RTCIceServer[] = [...GOOGLE_STUN_SERVERS];
  const staticTurns = buildStaticTurnServers();
  baseServers.push(...staticTurns);

  const meteredDomain = readRuntimeViteEnv('VITE_METERED_DOMAIN');
  const meteredApiKey = readRuntimeViteEnv('VITE_METERED_API_KEY');
  let note: string | undefined;

  if (meteredDomain && meteredApiKey) {
    const normalizedHost = meteredDomain.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const apiUrl = `https://${normalizedHost}/api/v1/turn/credentials?apiKey=${encodeURIComponent(
      meteredApiKey
    )}`;
    try {
      const res = await fetch(apiUrl);
      if (res.ok) {
        const fetched = (await res.json()) as RTCIceServer[];
        if (Array.isArray(fetched)) {
          for (const item of fetched) {
            if (!item || !item.urls) continue;
            baseServers.push(item);
          }
          note = `Fetched ${fetched.length} ICE entries from Metered API`;
        }
      } else {
        note = `Metered API returned HTTP ${res.status}`;
      }
    } catch (err) {
      note = `Metered API fetch failed: ${err instanceof Error ? err.message : String(err)}`;
    }
  }

  return {
    iceServers: baseServers,
    summary: summarizeIceServers(baseServers),
    note,
  };
}

export function getDisplayMediaConstraints(preset: QualityPreset): DisplayMediaStreamOptions {
  const profile = QUALITY_PROFILES[preset];
  return {
    video: {
      width: { ideal: profile.width, max: profile.width },
      height: { ideal: profile.height, max: profile.height },
      frameRate: { ideal: profile.maxFramerate, max: profile.maxFramerate },
    },
    audio: true,
  };
}

export async function applyCinemaSenderQuality(
  sender: RTCRtpSender,
  preset: QualityPreset,
  autoScaleOverride?: { maxBitrateBps: number; scaleDownBy: number }
): Promise<void> {
  if (!sender.track || sender.track.kind !== 'video') return;

  const profile = QUALITY_PROFILES[preset];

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
