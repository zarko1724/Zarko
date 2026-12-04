import { doc, getDoc, serverTimestamp, setDoc } from 'firebase/firestore';
import { db } from './firebase';

const ROOM_CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const ROOM_ID_REGEX = /^[a-zA-Z0-9_-]{3,32}$/;

export function isValidRoomId(roomId: string): boolean {
  return ROOM_ID_REGEX.test(roomId.trim());
}

export function extractRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';
  const match = trimmed.match(/\/room\/([a-zA-Z0-9_-]{3,32})/i);
  if (match) return match[1];
  const cleaned = trimmed.replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.slice(0, 32);
}

export function generateParticipantId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function randomRoomCode(length = 6): string {
  let code = '';
  for (let i = 0; i < length; i++) {
    const idx =
      typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function'
        ? crypto.getRandomValues(new Uint32Array(1))[0] % ROOM_CODE_ALPHABET.length
        : Math.floor(Math.random() * ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[idx];
  }
  return code;
}

export async function createFirestoreRoom(
  displayName: string
): Promise<{ roomId: string; hostId: string }> {
  const cleanHostName = displayName.trim().replace(/\s+/g, ' ').slice(0, 32) || 'Host';
  const hostId = generateParticipantId();

  // Generate a unique 6-character room ID
  let roomId = randomRoomCode(6);
  for (let attempt = 0; attempt < 5; attempt++) {
    const snap = await getDoc(doc(db, 'rooms', roomId));
    if (!snap.exists()) break;
    roomId = randomRoomCode(6);
  }

  await setDoc(doc(db, 'rooms', roomId), {
    hostName: cleanHostName,
    hostId,
    createdAt: serverTimestamp(),
    active: true,
    playback: {
      isPlaying: false,
      currentTime: 0,
      playbackRate: 1,
      updatedAt: serverTimestamp(),
      updatedById: hostId,
      updatedByName: cleanHostName,
      action: 'init',
      actionId: 'init',
      pausedForBuffer: false,
    },
  });

  return { roomId, hostId };
}

export async function checkRoomExists(roomId: string): Promise<{
  exists: boolean;
  active: boolean;
  hostId?: string;
  hostName?: string;
}> {
  const trimmed = roomId.trim();
  if (!isValidRoomId(trimmed)) {
    return { exists: false, active: false };
  }
  const snap = await getDoc(doc(db, 'rooms', trimmed));
  if (!snap.exists()) {
    return { exists: false, active: false };
  }
  const data = snap.data();
  return {
    exists: true,
    active: data.active !== false,
    hostId: typeof data.hostId === 'string' ? data.hostId : undefined,
    hostName: typeof data.hostName === 'string' ? data.hostName : undefined,
  };
}
