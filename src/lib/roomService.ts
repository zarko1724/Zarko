import {
  collection,
  doc,
  getDoc,
  getDocs,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
} from 'firebase/firestore';
import { db, ensureSignedIn } from './firebase';

const ROOM_CODE_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
const ROOM_ID_REGEX = /^[a-zA-Z0-9_-]{3,32}$/;
const CLIENT_ID_STORAGE_KEY = 'zarko_studio_client_id';

export const MAX_ROOM_PARTICIPANTS = 2;
const STALE_JOIN_CHECK_MS = 90_000;

export function isValidRoomId(roomId: string): boolean {
  return ROOM_ID_REGEX.test(roomId.trim());
}

export function extractRoomCode(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) return '';

  // Support full URLs like https://domain/?room=abc123 or https://domain/room/abc123
  try {
    if (/^https?:\/\//i.test(trimmed) || trimmed.includes('?room=')) {
      const url = new URL(
        trimmed.startsWith('http') ? trimmed : `https://example.com/${trimmed.replace(/^\/+/, '')}`
      );
      const queryRoom = url.searchParams.get('room');
      if (queryRoom && isValidRoomId(queryRoom)) {
        return queryRoom.trim();
      }
      const pathMatch = url.pathname.match(/\/room\/([a-zA-Z0-9_-]{3,32})/i);
      if (pathMatch) {
        return pathMatch[1];
      }
    }
  } catch {
    // Fallback to regex parsing below
  }

  const pathMatch = trimmed.match(/\/room\/([a-zA-Z0-9_-]{3,32})/i);
  if (pathMatch) return pathMatch[1];

  const queryMatch = trimmed.match(/[?&]room=([a-zA-Z0-9_-]{3,32})/i);
  if (queryMatch) return queryMatch[1];

  const cleaned = trimmed.replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.slice(0, 32);
}

export function generateParticipantId(): string {
  if (typeof window !== 'undefined') {
    try {
      const existing = window.localStorage.getItem(CLIENT_ID_STORAGE_KEY);
      if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
        return existing;
      }
    } catch {
      // Ignore storage access errors
    }
  }

  const created =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
    } catch {
      // Ignore storage write errors
    }
  }

  return created;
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

export function parseFirestoreMillis(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    return raw;
  }
  if (raw instanceof Timestamp) {
    return raw.toMillis();
  }
  if (
    raw &&
    typeof raw === 'object' &&
    'toMillis' in raw &&
    typeof (raw as { toMillis: unknown }).toMillis === 'function'
  ) {
    return (raw as { toMillis: () => number }).toMillis();
  }
  return null;
}

export function countActiveParticipants(
  docs: Array<{ id: string; data: () => Record<string, unknown> }>,
  excludeId?: string
): number {
  const now = Date.now();
  let count = 0;
  for (const d of docs) {
    if (excludeId && d.id === excludeId) continue;
    const raw = d.data();
    // Respect explicit offline / left status
    if (raw.isOnline === false) continue;

    const lastSeenAtMs = parseFirestoreMillis(raw.lastSeenAt);
    const lastSeenMs = parseFirestoreMillis(raw.lastSeen);
    const lastJoinedMs = parseFirestoreMillis(raw.lastJoinedAt);
    const joinedAtMs = parseFirestoreMillis(raw.joinedAt);
    const referenceMs = lastSeenAtMs ?? lastSeenMs ?? lastJoinedMs ?? joinedAtMs;
    if (referenceMs === null || now - referenceMs <= STALE_JOIN_CHECK_MS) {
      count += 1;
    }
  }
  return count;
}

export async function createFirestoreRoom(
  displayName: string
): Promise<{ roomId: string; hostId: string }> {
  const user = await ensureSignedIn();
  const cleanHostName = displayName.trim().replace(/\s+/g, ' ').slice(0, 32) || 'Host';
  const hostId = user?.uid || generateParticipantId();

  // Generate a unique 6-character room ID
  let roomId = randomRoomCode(6);
  for (let attempt = 0; attempt < 5; attempt++) {
    const snap = await getDoc(doc(db, 'rooms', roomId));
    if (!snap.exists()) break;
    roomId = randomRoomCode(6);
  }

  try {
    await setDoc(doc(db, 'rooms', roomId), {
      hostName: cleanHostName,
      hostId,
      hostUid: user?.uid || null,
      createdAt: serverTimestamp(),
      lastActivityAt: serverTimestamp(),
      closedAt: null,
      isActive: true,
      participantCount: 0,
      activeParticipantCount: 0,
      status: 'active',
      endedAt: null,
      active: true,
      maxParticipants: MAX_ROOM_PARTICIPANTS,
      mode: 'file',
      playback: {
        action: 'init',
        currentTime: 0,
        isPlaying: false,
        playbackRate: 1,
        updatedBy: hostId,
        updatedByName: cleanHostName,
        updateId: 'init',
        updatedAt: serverTimestamp(),
        seq: 0,
      },
      ytPlayback: {
        action: 'init',
        videoId: '',
        currentTime: 0,
        isPlaying: false,
        playbackRate: 1,
        updatedBy: hostId,
        updatedByName: cleanHostName,
        updateId: 'init',
        updatedAt: serverTimestamp(),
        seq: 0,
      },
    });
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    console.error('[Zarko Studio Room Create Error]', { code, roomId, hostId, err });
    throw err;
  }

  return { roomId, hostId };
}

export async function checkRoomExists(
  roomId: string,
  excludeClientId?: string
): Promise<{
  exists: boolean;
  active: boolean;
  ended: boolean;
  closed: boolean;
  isFull: boolean;
  maxParticipants: number;
  hostId?: string;
  hostName?: string;
}> {
  const trimmed = roomId.trim();
  if (!isValidRoomId(trimmed)) {
    return {
      exists: false,
      active: false,
      ended: false,
      closed: false,
      isFull: false,
      maxParticipants: MAX_ROOM_PARTICIPANTS,
    };
  }
  const authUser = await ensureSignedIn();
  if (!authUser) {
    console.error('[Zarko Studio Auth Error] Cannot verify room without authentication.');
    throw new Error('Authentication failed. Please refresh and try again.');
  }
  let snap;
  try {
    snap = await getDoc(doc(db, 'rooms', trimmed));
  } catch (err) {
    const code = (err as { code?: string } | null)?.code;
    console.error('[Zarko Studio Room Check Error]', { code, roomId: trimmed, err });
    throw err;
  }
  if (!snap.exists()) {
    return {
      exists: false,
      active: false,
      ended: false,
      closed: false,
      isFull: false,
      maxParticipants: MAX_ROOM_PARTICIPANTS,
    };
  }
  const data = snap.data();
  // Rooms without isActive are treated as active; only isActive === false means closed
  const closed = data.isActive === false;
  const active = !closed;
  const maxParticipants =
    typeof data.maxParticipants === 'number' && data.maxParticipants > 0
      ? data.maxParticipants
      : MAX_ROOM_PARTICIPANTS;

  let isFull = false;
  if (active) {
    const activeCount =
      typeof data.activeParticipantCount === 'number' &&
      Number.isFinite(data.activeParticipantCount)
        ? data.activeParticipantCount
        : 0;
    if (activeCount >= maxParticipants) {
      isFull = true;
      const uidToCheck = excludeClientId || authUser.uid;
      if (uidToCheck) {
        try {
          const selfSnap = await getDoc(doc(db, 'rooms', trimmed, 'participants', uidToCheck));
          if (selfSnap.exists() && selfSnap.data()?.isOnline !== false) {
            isFull = false;
          }
        } catch {
          // If unreadable, keep capacity check result
        }
      }
    }
  }

  return {
    exists: true,
    active,
    ended: closed,
    closed,
    isFull,
    maxParticipants,
    hostId: typeof data.hostId === 'string' ? data.hostId : undefined,
    hostName: typeof data.hostName === 'string' ? data.hostName : undefined,
  };
}

export async function closeRoomByOwner(roomId: string): Promise<void> {
  const participantsSnap = await getDocs(collection(db, 'rooms', roomId, 'participants'));
  const roomRef = doc(db, 'rooms', roomId);
  const participantsToMarkLeft = participantsSnap.docs.filter((d) => {
    const data = d.data();
    return data.isOnline !== false || data.leftAt == null;
  });

  const chunkSize = 400;
  for (let i = 0; i < Math.max(1, participantsToMarkLeft.length); i += chunkSize) {
    const batch = writeBatch(db);
    if (i === 0) {
      batch.update(roomRef, {
        isActive: false,
        closedAt: serverTimestamp(),
        active: false,
        status: 'ended',
        endedAt: serverTimestamp(),
        activeParticipantCount: 0,
        lastActivityAt: serverTimestamp(),
      });
    }
    const chunk = participantsToMarkLeft.slice(i, i + chunkSize);
    for (const pDoc of chunk) {
      batch.update(pDoc.ref, {
        isOnline: false,
        leftAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
        lastSeen: serverTimestamp(),
        adPlaying: false,
      });
    }
    await batch.commit();
  }
}

export async function closeAllActiveRoomsByOwner(roomIds: string[]): Promise<void> {
  for (const roomId of roomIds) {
    await closeRoomByOwner(roomId);
  }
}
