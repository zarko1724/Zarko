export interface ParticipantFileInfo {
  name: string;
  size: number;
  duration: number;
  ready: boolean;
  buffering: boolean;
}

export type PlaybackAction =
  | 'init'
  | 'play'
  | 'pause'
  | 'seek'
  | 'rate'
  | 'buffer-pause'
  | 'buffer-resume';

export interface PlaybackState {
  isPlaying: boolean;
  currentTime: number;
  playbackRate: number;
  updatedAt: number;
  updatedById: string;
  updatedByName: string;
  action: PlaybackAction;
  actionId: string;
  seq: number;
  pausedForBuffer?: boolean;
}

export interface Participant {
  id: string;
  name: string;
  isHost: boolean;
  joinedAt: number;
  lastSeen?: number;
  fileInfo?: ParticipantFileInfo | null;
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
  participants: Participant[];
  playback: PlaybackState;
  messages: ChatMessage[];
}
