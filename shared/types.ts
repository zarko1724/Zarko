export type WatchMode = 'file' | 'youtube';

export interface ParticipantFileInfo {
  name: string;
  size: number;
  duration: number;
  ready: boolean;
}

export type PlaybackAction = 'init' | 'play' | 'pause' | 'seek' | 'rate';

export interface PlaybackState {
  action: PlaybackAction;
  currentTime: number;
  isPlaying: boolean;
  playbackRate: number;
  updatedBy: string;
  updatedByName: string;
  updateId: string;
  updatedAt: number;
  seq: number;
}

export type YouTubeAction = 'init' | 'load' | 'play' | 'pause' | 'seek' | 'rate';

export interface YouTubePlaybackState {
  action: YouTubeAction;
  videoId: string;
  currentTime: number;
  isPlaying: boolean;
  playbackRate: number;
  updatedBy: string;
  updatedByName: string;
  updateId: string;
  updatedAt: number;
  seq: number;
}

export type ParticipantRole = 'host' | 'guest';

export interface Participant {
  id: string;
  clientId: string;
  name: string;
  role: ParticipantRole;
  isHost: boolean;
  joinedAt: number;
  lastJoinedAt?: number;
  lastSeenAt?: number;
  lastSeen?: number;
  leftAt?: number | null;
  isOnline: boolean;
  joinCount: number;
  fileInfo?: ParticipantFileInfo | null;
  adPlaying?: boolean;
}

export interface ChatMessage {
  id: string;
  senderId: string;
  senderClientId: string;
  senderName: string;
  text: string;
  timestamp: number;
}

export type RoomStatus = 'active' | 'ended';

export interface RoomState {
  roomId: string;
  hostId: string;
  status: RoomStatus;
  mode: WatchMode;
  participants: Participant[];
  playback: PlaybackState;
  ytPlayback: YouTubePlaybackState;
  messages: ChatMessage[];
}
