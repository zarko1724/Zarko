export type QualityPreset = 'auto' | '720p' | '1080p' | '1440p' | '2160p';

export type MediaSourceType =
  | 'none'
  | 'youtube'
  | 'html5'
  | 'hls'
  | 'iframe'
  | 'webrtc-file'
  | 'webrtc-screen';

export interface MediaSource {
  type: MediaSourceType;
  url?: string;
  videoId?: string;
  title?: string;
  presenterId?: string;
  presenterName?: string;
}

export interface PlaybackState {
  isPlaying: boolean;
  position: number;
  playbackRate: number;
  updatedAt: number;
}

export interface Participant {
  id: string;
  name: string;
  isHost: boolean;
  micOn: boolean;
  camOn: boolean;
  isPresenting: boolean;
  camStreamId: string | null;
  cinemaStreamId: string | null;
  joinedAt: number;
  lastSeen?: number;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  timestamp: number;
}

export interface RoomState {
  roomId: string;
  hostId: string;
  guestsCanControl: boolean;
  participants: Participant[];
  mediaSource: MediaSource;
  playback: PlaybackState;
  messages: ChatMessage[];
  serverTime: number;
}

export interface PlaybackUpdatePayload {
  isPlaying?: boolean;
  position?: number;
  playbackRate?: number;
}

export interface WebRTCSignalPayload {
  targetId: string;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export interface DebugLogEntry {
  id: number;
  timestamp: string;
  category: string;
  message: string;
}

export interface DebugRemoteTrackState {
  id: string;
  kind: 'audio' | 'video';
  muted: boolean;
  enabled: boolean;
  readyState: MediaStreamTrackState;
}

export interface PeerDebugInfo {
  peerId: string;
  displayName: string;
  isOfferer: boolean;
  connectionState: RTCPeerConnectionState;
  iceConnectionState: RTCIceConnectionState;
  iceGatheringState: RTCIceGatheringState;
  signalingState: RTCSignalingState;
  localAudioTracks: number;
  localVideoTracks: number;
  remoteAudioTracks: DebugRemoteTrackState[];
  remoteVideoTracks: DebugRemoteTrackState[];
  selectedCandidatePairType: string;
}

export interface IceConfigSummary {
  stunCount: number;
  turnCount: number;
  hasTurnUsername: boolean;
  hasTurnCredential: boolean;
  turnWarning: string | null;
  viteEnvFlags: Array<{ name: string; defined: boolean }>;
}

export interface WatchPartyDebugInfo {
  selfPeerId: string;
  roomId: string;
  firestoreParticipantCount: number;
  activeParticipantCount: number;
  firestoreParticipantsSummary: Array<{
    id: string;
    name: string;
    lastSeenAgeSec: number | null;
    stale: boolean;
  }>;
  iceConfig: IceConfigSummary;
  peers: PeerDebugInfo[];
  logs: DebugLogEntry[];
}

