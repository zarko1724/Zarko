import crypto from 'node:crypto';
import type {
  ChatMessage,
  MediaSource,
  Participant,
  PlaybackState,
  PlaybackUpdatePayload,
  RoomState,
} from '../shared/types.ts';

interface InternalRoom {
  roomId: string;
  hostId: string;
  guestsCanControl: boolean;
  participants: Map<string, Participant>;
  mediaSource: MediaSource;
  playback: PlaybackState;
  messages: ChatMessage[];
  cleanupTimer: ReturnType<typeof setTimeout> | null;
}

const ROOM_ID_REGEX = /^[a-zA-Z0-9_-]{3,32}$/;
const MAX_MESSAGES_PER_ROOM = 150;
const EMPTY_ROOM_TTL_MS = 15 * 60 * 1000;

export function sanitizeDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Guest';
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 32);
  return cleaned.length > 0 ? cleaned : 'Guest';
}

export function isValidRoomId(roomId: unknown): roomId is string {
  return typeof roomId === 'string' && ROOM_ID_REGEX.test(roomId);
}

export function isSafeHttpUrl(rawUrl: unknown): rawUrl is string {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export class RoomManager {
  private rooms = new Map<string, InternalRoom>();

  public generateRoomId(): string {
    const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      const idx = crypto.randomInt(0, alphabet.length);
      code += alphabet[idx];
    }
    if (this.rooms.has(code)) {
      return this.generateRoomId();
    }
    return code;
  }

  public createRoom(requestedId?: string): InternalRoom {
    const roomId = requestedId && isValidRoomId(requestedId) ? requestedId : this.generateRoomId();
    const existing = this.rooms.get(roomId);
    if (existing) {
      if (existing.cleanupTimer) {
        clearTimeout(existing.cleanupTimer);
        existing.cleanupTimer = null;
      }
      return existing;
    }

    const room: InternalRoom = {
      roomId,
      hostId: '',
      guestsCanControl: false,
      participants: new Map(),
      mediaSource: { type: 'none' },
      playback: {
        isPlaying: false,
        position: 0,
        playbackRate: 1,
        updatedAt: Date.now(),
      },
      messages: [],
      cleanupTimer: null,
    };

    this.rooms.set(roomId, room);
    return room;
  }

  public getRoom(roomId: string): InternalRoom | undefined {
    return this.rooms.get(roomId);
  }

  public joinRoom(
    roomId: string,
    socketId: string,
    displayName: string,
    options?: { micOn?: boolean; camOn?: boolean }
  ): { room: InternalRoom; participant: Participant; existingParticipantIds: string[] } {
    const room = this.createRoom(roomId);
    if (room.cleanupTimer) {
      clearTimeout(room.cleanupTimer);
      room.cleanupTimer = null;
    }

    const existingParticipantIds = Array.from(room.participants.keys());
    const isHost = room.participants.size === 0 || !room.hostId || !room.participants.has(room.hostId);
    if (isHost) {
      room.hostId = socketId;
    }

    const participant: Participant = {
      id: socketId,
      name: sanitizeDisplayName(displayName),
      isHost,
      micOn: options?.micOn ?? true,
      camOn: options?.camOn ?? false,
      isPresenting: false,
      camStreamId: null,
      cinemaStreamId: null,
      joinedAt: Date.now(),
    };

    room.participants.set(socketId, participant);
    return { room, participant, existingParticipantIds };
  }

  public leaveRoom(roomId: string, socketId: string): {
    room: InternalRoom | null;
    removed: Participant | null;
    newHostId: string | null;
    mediaCleared: boolean;
  } {
    const room = this.rooms.get(roomId);
    if (!room) {
      return { room: null, removed: null, newHostId: null, mediaCleared: false };
    }

    const removed = room.participants.get(socketId) || null;
    room.participants.delete(socketId);

    let mediaCleared = false;
    if (
      (room.mediaSource.type === 'webrtc-file' || room.mediaSource.type === 'webrtc-screen') &&
      room.mediaSource.presenterId === socketId
    ) {
      room.mediaSource = { type: 'none' };
      room.playback = {
        isPlaying: false,
        position: 0,
        playbackRate: 1,
        updatedAt: Date.now(),
      };
      mediaCleared = true;
    }

    let newHostId: string | null = null;
    if (room.participants.size === 0) {
      room.hostId = '';
      room.cleanupTimer = setTimeout(() => {
        const current = this.rooms.get(roomId);
        if (current && current.participants.size === 0) {
          this.rooms.delete(roomId);
        }
      }, EMPTY_ROOM_TTL_MS);
    } else if (room.hostId === socketId) {
      const nextHost = Array.from(room.participants.values()).sort((a, b) => a.joinedAt - b.joinedAt)[0];
      if (nextHost) {
        nextHost.isHost = true;
        room.hostId = nextHost.id;
        newHostId = nextHost.id;
      }
    }

    return { room, removed, newHostId, mediaCleared };
  }

  public canControlPlayback(room: InternalRoom, socketId: string): boolean {
    if (room.hostId === socketId) return true;
    return room.guestsCanControl && room.participants.has(socketId);
  }

  public setGuestsCanControl(roomId: string, socketId: string, allow: boolean): InternalRoom | null {
    const room = this.rooms.get(roomId);
    if (!room || room.hostId !== socketId) return null;
    room.guestsCanControl = Boolean(allow);
    return room;
  }

  public setMediaSource(
    roomId: string,
    socketId: string,
    source: MediaSource
  ): { room: InternalRoom; mediaSource: MediaSource; playback: PlaybackState } | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;

    // Only authorized controllers can change URL/embed sources; presenter can start/stop their own stream if authorized
    if (!this.canControlPlayback(room, socketId)) {
      return null;
    }

    const participant = room.participants.get(socketId);
    if (!participant) return null;

    // Validate URL sources strictly
    if (source.type === 'youtube' || source.type === 'html5' || source.type === 'hls' || source.type === 'iframe') {
      if (!isSafeHttpUrl(source.url)) {
        return null;
      }
    }

    // Clear presenting flag from previous presenter if switching source
    for (const p of room.participants.values()) {
      p.isPresenting = false;
      if (source.type !== 'webrtc-file' && source.type !== 'webrtc-screen') {
        p.cinemaStreamId = null;
      }
    }

    const cleanSource: MediaSource = {
      type: source.type,
      url: source.url?.trim().slice(0, 2048),
      videoId: source.videoId?.trim().slice(0, 64),
      title: source.title?.trim().slice(0, 120),
      presenterId:
        source.type === 'webrtc-file' || source.type === 'webrtc-screen' ? socketId : undefined,
      presenterName:
        source.type === 'webrtc-file' || source.type === 'webrtc-screen'
          ? participant.name
          : undefined,
    };

    if (cleanSource.type === 'webrtc-file' || cleanSource.type === 'webrtc-screen') {
      participant.isPresenting = true;
    }

    room.mediaSource = cleanSource;
    room.playback = {
      isPlaying: cleanSource.type === 'webrtc-screen' || cleanSource.type === 'webrtc-file',
      position: 0,
      playbackRate: 1,
      updatedAt: Date.now(),
    };

    return { room, mediaSource: room.mediaSource, playback: room.playback };
  }

  public updatePlayback(
    roomId: string,
    socketId: string,
    payload: PlaybackUpdatePayload
  ): PlaybackState | null {
    const room = this.rooms.get(roomId);
    if (!room || !this.canControlPlayback(room, socketId)) {
      return null;
    }

    const now = Date.now();
    const currentEstimatedPos = room.playback.isPlaying
      ? room.playback.position + ((now - room.playback.updatedAt) / 1000) * room.playback.playbackRate
      : room.playback.position;

    const nextIsPlaying =
      typeof payload.isPlaying === 'boolean' ? payload.isPlaying : room.playback.isPlaying;
    const nextPosition =
      typeof payload.position === 'number' && Number.isFinite(payload.position) && payload.position >= 0
        ? payload.position
        : Math.max(0, currentEstimatedPos);
    const nextRate =
      typeof payload.playbackRate === 'number' &&
      Number.isFinite(payload.playbackRate) &&
      payload.playbackRate >= 0.25 &&
      payload.playbackRate <= 4
        ? payload.playbackRate
        : room.playback.playbackRate;

    room.playback = {
      isPlaying: nextIsPlaying,
      position: nextPosition,
      playbackRate: nextRate,
      updatedAt: now,
    };

    return room.playback;
  }

  public updateParticipantMedia(
    roomId: string,
    socketId: string,
    updates: {
      micOn?: boolean;
      camOn?: boolean;
      camStreamId?: string | null;
      cinemaStreamId?: string | null;
    }
  ): Participant | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;

    if (typeof updates.micOn === 'boolean') participant.micOn = updates.micOn;
    if (typeof updates.camOn === 'boolean') participant.camOn = updates.camOn;
    if (updates.camStreamId !== undefined) participant.camStreamId = updates.camStreamId;
    if (updates.cinemaStreamId !== undefined) participant.cinemaStreamId = updates.cinemaStreamId;

    return participant;
  }

  public addChatMessage(roomId: string, socketId: string, rawText: unknown): ChatMessage | null {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const participant = room.participants.get(socketId);
    if (!participant) return null;
    if (typeof rawText !== 'string') return null;

    const text = rawText.trim().slice(0, 1000);
    if (!text) return null;

    const message: ChatMessage = {
      id: crypto.randomUUID(),
      senderId: socketId,
      senderName: participant.name,
      text,
      timestamp: Date.now(),
    };

    room.messages.push(message);
    if (room.messages.length > MAX_MESSAGES_PER_ROOM) {
      room.messages.shift();
    }

    return message;
  }

  public serializeRoom(room: InternalRoom): RoomState {
    const now = Date.now();
    const livePosition = room.playback.isPlaying
      ? room.playback.position + ((now - room.playback.updatedAt) / 1000) * room.playback.playbackRate
      : room.playback.position;

    return {
      roomId: room.roomId,
      hostId: room.hostId,
      guestsCanControl: room.guestsCanControl,
      participants: Array.from(room.participants.values()),
      mediaSource: room.mediaSource,
      playback: {
        ...room.playback,
        position: Math.max(0, livePosition),
        updatedAt: now,
      },
      messages: room.messages,
      serverTime: now,
    };
  }
}
