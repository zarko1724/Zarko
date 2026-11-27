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
