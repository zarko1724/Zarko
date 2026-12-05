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

export interface Participant {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  lastSeen?: number;
  fileInfo?: ParticipantFileInfo | null;
  adPlaying?: boolean;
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
  mode: WatchMode;
  participants: Participant[];
  playback: PlaybackState;
  ytPlayback: YouTubePlaybackState;
  messages: ChatMessage[];
}
