import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  doc,
  getDoc,
  increment,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  type Unsubscribe,
} from 'firebase/firestore';
import type {
  ChatMessage,
  Participant,
  ParticipantFileInfo,
  ParticipantRole,
  PlaybackAction,
  PlaybackState,
  RoomState,
  RoomStatus,
  WatchMode,
  YouTubeAction,
  YouTubePlaybackState,
} from '../../shared/types';
import {
  db,
  ensureSignedIn,
  firebaseConfig,
  formatFirebaseError,
  getCachedIdToken,
} from '../lib/firebase';
import { MAX_ROOM_PARTICIPANTS } from '../lib/roomService';

interface UseWatchPartyOptions {
  roomId: string;
  displayName: string;
  participantId: string;
  isChatVisible: boolean;
}

const HEARTBEAT_INTERVAL_MS = 30_000;
const STALE_PARTICIPANT_MS = 300_000;

function parseTimestampMs(raw: unknown): number | null {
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

function sendKeepaliveLeaveCommit(roomId: string, participantId: string): void {
  if (typeof fetch !== 'function') return;
  const projectId = firebaseConfig.projectId;
  const apiKey = encodeURIComponent(firebaseConfig.apiKey);
  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/databases/(default)/documents:commit?key=${apiKey}`;
  const participantDocName = `projects/${projectId}/databases/(default)/documents/rooms/${roomId}/participants/${participantId}`;
  const roomDocName = `projects/${projectId}/databases/(default)/documents/rooms/${roomId}`;
  const idToken = getCachedIdToken();

  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (idToken) {
      headers.Authorization = `Bearer ${idToken}`;
    }

    fetch(url, {
      method: 'POST',
      keepalive: true,
      headers,
      body: JSON.stringify({
        writes: [
          {
            update: {
              name: participantDocName,
              fields: {
                isOnline: { booleanValue: false },
              },
            },
            updateMask: {
              fieldPaths: ['isOnline'],
            },
            updateTransforms: [
              { fieldPath: 'leftAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'lastSeenAt', setToServerValue: 'REQUEST_TIME' },
              { fieldPath: 'lastSeen', setToServerValue: 'REQUEST_TIME' },
            ],
            currentDocument: { exists: true },
          },
        ],
      }),
    }).catch(() => {});

    fetch(url, {
      method: 'POST',
      keepalive: true,
      headers,
      body: JSON.stringify({
        writes: [
          {
            transform: {
              document: roomDocName,
              fieldTransforms: [
                { fieldPath: 'activeParticipantCount', increment: { integerValue: '-1' } },
                { fieldPath: 'lastActivityAt', setToServerValue: 'REQUEST_TIME' },
              ],
            },
            currentDocument: { exists: true },
          },
        ],
      }),
    }).catch(() => {});
  } catch {
    // ignore network errors during unload
  }
}

function formatShortTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

function parsePlayback(raw: unknown): PlaybackState {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const updatedAtMs = parseTimestampMs(data.updatedAt) ?? Date.now();
  const rawAction = typeof data.action === 'string' ? data.action : 'init';
  const action: PlaybackAction =
    rawAction === 'play' ||
    rawAction === 'pause' ||
    rawAction === 'seek' ||
    rawAction === 'rate' ||
    rawAction === 'init'
      ? rawAction
      : 'seek';

  const updatedBy =
    typeof data.updatedBy === 'string'
      ? data.updatedBy
      : typeof data.updatedById === 'string'
        ? data.updatedById
        : '';

  const updateId =
    typeof data.updateId === 'string'
      ? data.updateId
      : typeof data.actionId === 'string'
        ? data.actionId
        : 'init';

  return {
    action,
    currentTime:
      typeof data.currentTime === 'number' && Number.isFinite(data.currentTime) && data.currentTime >= 0
        ? data.currentTime
        : typeof data.position === 'number' && Number.isFinite(data.position) && data.position >= 0
          ? data.position
          : 0,
    isPlaying: Boolean(data.isPlaying),
    playbackRate:
      typeof data.playbackRate === 'number' &&
      Number.isFinite(data.playbackRate) &&
      data.playbackRate > 0
        ? data.playbackRate
        : 1,
    updatedBy,
    updatedByName: typeof data.updatedByName === 'string' ? data.updatedByName : 'Partner',
    updateId,
    updatedAt: updatedAtMs,
    seq: typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : 0,
  };
}

function parseYouTubePlayback(raw: unknown): YouTubePlaybackState {
  const data = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const updatedAtMs = parseTimestampMs(data.updatedAt) ?? Date.now();
  const rawAction = typeof data.action === 'string' ? data.action : 'init';
  const action: YouTubeAction =
    rawAction === 'load' ||
    rawAction === 'play' ||
    rawAction === 'pause' ||
    rawAction === 'seek' ||
    rawAction === 'rate' ||
    rawAction === 'init'
      ? rawAction
      : 'seek';

  return {
    action,
    videoId: typeof data.videoId === 'string' ? data.videoId : '',
    currentTime:
      typeof data.currentTime === 'number' && Number.isFinite(data.currentTime) && data.currentTime >= 0
        ? data.currentTime
        : 0,
    isPlaying: Boolean(data.isPlaying),
    playbackRate:
      typeof data.playbackRate === 'number' &&
      Number.isFinite(data.playbackRate) &&
      data.playbackRate > 0
        ? data.playbackRate
        : 1,
    updatedBy: typeof data.updatedBy === 'string' ? data.updatedBy : '',
    updatedByName: typeof data.updatedByName === 'string' ? data.updatedByName : 'Partner',
    updateId: typeof data.updateId === 'string' ? data.updateId : 'init',
    updatedAt: updatedAtMs,
    seq: typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : 0,
  };
}

function parseFileInfo(raw: unknown): ParticipantFileInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Record<string, unknown>;
  if (typeof d.name !== 'string' || !d.name) return null;
  return {
    name: d.name,
    size: typeof d.size === 'number' && Number.isFinite(d.size) ? d.size : 0,
    duration: typeof d.duration === 'number' && Number.isFinite(d.duration) ? d.duration : 0,
    ready: Boolean(d.ready),
  };
}

export function useWatchParty({
  roomId,
  displayName,
  participantId,
  isChatVisible,
}: UseWatchPartyOptions) {
  const [joinError, setJoinError] = useState<string | null>(null);
  const [roomClosed, setRoomClosed] = useState(false);
  const [effectiveId, setEffectiveId] = useState(participantId);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [partnerToast, setPartnerToast] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'reconnecting'>(
    'connected'
  );

  const displayNameRef = useRef(displayName);
  displayNameRef.current = displayName;
  const effectiveIdRef = useRef(participantId);
  effectiveIdRef.current = effectiveId;

  const roomStateRef = useRef<RoomState | null>(null);
  const rawParticipantsRef = useRef<Participant[]>([]);
  const serverClockOffsetRef = useRef(0);
  const isChatVisibleRef = useRef(isChatVisible);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const initialMessagesLoadedRef = useRef(false);

  // File mode playback tracking
  const seenUpdateIdsRef = useRef<Set<string>>(new Set());
  const lastAppliedSeqRef = useRef<number>(0);
  const lastAppliedUpdatedAtRef = useRef<number>(0);

  // YouTube mode playback tracking
  const seenYtUpdateIdsRef = useRef<Set<string>>(new Set());
  const lastAppliedYtSeqRef = useRef<number>(0);
  const lastAppliedYtUpdatedAtRef = useRef<number>(0);

  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cleanedUpRef = useRef(false);
  const leftExplicitlyRef = useRef(false);
  const leftMarkedRef = useRef(false);
  const roomClosedRef = useRef(false);
  const joinedSuccessfullyRef = useRef(false);
  const localFileInfoRef = useRef<ParticipantFileInfo | null>(null);
  const localAdPlayingRef = useRef<boolean>(false);
  const lastRoomTotalCountRef = useRef<number>(-1);
  const lastRoomActiveCountRef = useRef<number>(-1);

  isChatVisibleRef.current = isChatVisible;

  useEffect(() => {
    if (isChatVisible) {
      setUnreadCount(0);
    }
  }, [isChatVisible]);

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      setConnectionStatus('connected');
      if (joinedSuccessfullyRef.current && !cleanedUpRef.current) {
        updateDoc(doc(db, 'rooms', roomId, 'participants', effectiveIdRef.current), {
          isOnline: true,
          leftAt: null,
          lastSeenAt: serverTimestamp(),
          lastSeen: serverTimestamp(),
        }).catch((err) => {
          console.error('[Zarko Studio Participant Update Error] Failed to mark online:', err);
        });
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
      setConnectionStatus('reconnecting');
      if (joinedSuccessfullyRef.current && !cleanedUpRef.current) {
        updateDoc(doc(db, 'rooms', roomId, 'participants', effectiveIdRef.current), {
          isOnline: false,
          leftAt: serverTimestamp(),
          lastSeenAt: serverTimestamp(),
          lastSeen: serverTimestamp(),
        }).catch((err) => {
          console.error('[Zarko Studio Participant Update Error] Failed to mark offline:', err);
        });
      }
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [roomId]);

  const showToast = useCallback((message: string) => {
    setPartnerToast(message);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setPartnerToast(null);
    }, 3500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Single Firestore subscription setup per room session — never re-created on UI renders
  useEffect(() => {
    let cancelled = false;
    cleanedUpRef.current = false;
    leftExplicitlyRef.current = false;
    leftMarkedRef.current = false;
    roomClosedRef.current = false;
    setRoomClosed(false);
    joinedSuccessfullyRef.current = false;
    seenMessageIdsRef.current.clear();
    seenUpdateIdsRef.current.clear();
    seenYtUpdateIdsRef.current.clear();
    initialMessagesLoadedRef.current = false;
    lastAppliedSeqRef.current = 0;
    lastAppliedUpdatedAtRef.current = 0;
    lastAppliedYtSeqRef.current = 0;
    lastAppliedYtUpdatedAtRef.current = 0;
    localAdPlayingRef.current = false;

    const unsubscribers: Unsubscribe[] = [];
    const retryTimers: Array<ReturnType<typeof setTimeout>> = [];
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let stalenessTimer: ReturnType<typeof setInterval> | undefined;

    let activeUid = participantId;
    const roomDocRef = doc(db, 'rooms', roomId);

    const markParticipantLeftBestEffort = (useKeepaliveFetch = false) => {
      if (
        !joinedSuccessfullyRef.current ||
        roomClosedRef.current ||
        leftExplicitlyRef.current ||
        leftMarkedRef.current
      ) {
        return;
      }
      leftMarkedRef.current = true;
      const pRef = doc(db, 'rooms', roomId, 'participants', activeUid);
      updateDoc(pRef, {
        isOnline: false,
        leftAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
        lastSeen: serverTimestamp(),
      }).catch((err) => {
        console.error('[Zarko Studio Participant Update Error] Failed to mark left:', err);
      });
      runTransaction(db, async (tx) => {
        const snap = await tx.get(roomDocRef);
        if (!snap.exists()) return;
        const cur = snap.data().activeParticipantCount;
        const next =
          typeof cur === 'number' && Number.isFinite(cur) ? Math.max(0, cur - 1) : 0;
        tx.update(roomDocRef, {
          activeParticipantCount: next,
          lastActivityAt: serverTimestamp(),
        });
      }).catch((err) => {
        console.error('[Zarko Studio Room Leave Error] Failed to decrement activeParticipantCount:', err);
      });
      if (useKeepaliveFetch) {
        sendKeepaliveLeaveCommit(roomId, activeUid);
      }
    };

    const cleanupAll = () => {
      if (cleanedUpRef.current) return;
      cleanedUpRef.current = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (stalenessTimer) clearInterval(stalenessTimer);
      retryTimers.forEach((t) => clearTimeout(t));
      unsubscribers.forEach((u) => {
        try {
          u();
        } catch {
          // ignore
        }
      });
      if (!leftExplicitlyRef.current && !roomClosedRef.current) {
        markParticipantLeftBestEffort(true);
      }
    };

    const handleBeforeUnload = () => {
      markParticipantLeftBestEffort(true);
    };

    const handlePageHide = (e: PageTransitionEvent) => {
      if (!e.persisted) {
        markParticipantLeftBestEffort(true);
      }
    };

    window.addEventListener('beforeunload', handleBeforeUnload);
    window.addEventListener('pagehide', handlePageHide);

    const init = async () => {
      const authUser = await ensureSignedIn();
      if (cancelled) return;
      if (!authUser) {
        console.error(
          '[Zarko Studio Auth Error] Firebase Anonymous authentication failed. Enable Anonymous sign-in in Firebase Console.'
        );
        setJoinError('Could not join room. Please enable Anonymous auth and try again.');
        return;
      }

      // Strictly use the authenticated Firebase UID so participants/{uid} matches request.auth.uid in rules
      activeUid = authUser.uid;
      effectiveIdRef.current = activeUid;
      setEffectiveId(activeUid);
      const participantDocRef = doc(db, 'rooms', roomId, 'participants', activeUid);

      let roomSnap;
      try {
        roomSnap = await getDoc(roomDocRef);
      } catch (err) {
        console.error('[Zarko Studio Room Error] Failed to load room:', err);
        if (!cancelled) {
          setJoinError(`Could not join room: ${formatFirebaseError(err, 'Unable to connect.')}`);
        }
        return;
      }

      if (cancelled) return;
      if (!roomSnap.exists()) {
        setJoinError('Room not found.');
        return;
      }

      const initialRoomData = roomSnap.data();
      // Treat old rooms without isActive as active; only explicit isActive === false is closed
      if (initialRoomData.isActive === false) {
        roomClosedRef.current = true;
        setRoomClosed(true);
        setJoinError('This room has been closed');
        return;
      }

      const maxParticipants =
        typeof initialRoomData.maxParticipants === 'number' && initialRoomData.maxParticipants > 0
          ? initialRoomData.maxParticipants
          : MAX_ROOM_PARTICIPANTS;

      let existingSelfDoc = false;
      let existingSelfData: Record<string, unknown> | null = null;
      try {
        const selfSnap = await getDoc(participantDocRef);
        if (cancelled) return;
        existingSelfDoc = selfSnap.exists();
        existingSelfData = existingSelfDoc ? (selfSnap.data() as Record<string, unknown>) : null;
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        console.error('[Zarko Studio Participant Error] Failed self check:', { code, err });
      }

      const wasAlreadyOnline = existingSelfDoc && existingSelfData?.isOnline !== false;
      const knownActiveCount =
        typeof initialRoomData.activeParticipantCount === 'number' &&
        Number.isFinite(initialRoomData.activeParticipantCount)
          ? initialRoomData.activeParticipantCount
          : 0;
      if (!wasAlreadyOnline && knownActiveCount >= maxParticipants) {
        setJoinError('Room is full');
        return;
      }

      const knownTotalCount =
        typeof initialRoomData.participantCount === 'number' &&
        Number.isFinite(initialRoomData.participantCount)
          ? initialRoomData.participantCount
          : 0;

      const amHost = initialRoomData.hostId === activeUid;
      const role: ParticipantRole = amHost ? 'host' : 'guest';
      const initialMode: WatchMode = initialRoomData.mode === 'youtube' ? 'youtube' : 'file';
      const initialStatus: RoomStatus =
        initialRoomData.isActive === false ? 'ended' : 'active';
      const initialPlayback = parsePlayback(initialRoomData.playback);
      const initialYtPlayback = parseYouTubePlayback(initialRoomData.ytPlayback);

      seenUpdateIdsRef.current.add(initialPlayback.updateId);
      lastAppliedSeqRef.current = initialPlayback.seq;
      lastAppliedUpdatedAtRef.current = initialPlayback.updatedAt;

      seenYtUpdateIdsRef.current.add(initialYtPlayback.updateId);
      lastAppliedYtSeqRef.current = initialYtPlayback.seq;
      lastAppliedYtUpdatedAtRef.current = initialYtPlayback.updatedAt;

      const seedState: RoomState = {
        roomId,
        hostId: typeof initialRoomData.hostId === 'string' ? initialRoomData.hostId : activeUid,
        status: initialStatus,
        mode: initialMode,
        participants: [],
        playback: initialPlayback,
        ytPlayback: initialYtPlayback,
        messages: [],
      };

      const cleanName = displayNameRef.current.trim().slice(0, 32) || 'Guest';

      const writeSelfParticipant = async (isRejoin: boolean, incrementJoinCount = true) => {
        if (isRejoin) {
          const preservedClientId =
            typeof existingSelfData?.clientId === 'string' && existingSelfData.clientId
              ? existingSelfData.clientId
              : activeUid;
          const preservedUserId =
            typeof existingSelfData?.userId === 'string' && existingSelfData.userId
              ? existingSelfData.userId
              : activeUid;
          // Preserve original joinedAt, update lastJoinedAt, reset leftAt, mark online
          await setDoc(
            participantDocRef,
            {
              id: activeUid,
              clientId: preservedClientId,
              userId: preservedUserId,
              name: cleanName,
              role,
              isHost: amHost,
              lastJoinedAt: serverTimestamp(),
              lastSeenAt: serverTimestamp(),
              lastSeen: serverTimestamp(),
              leftAt: null,
              isOnline: true,
              ...(incrementJoinCount ? { joinCount: increment(1) } : {}),
              fileInfo: localFileInfoRef.current,
              adPlaying: false,
            },
            { merge: true }
          );
        } else {
          await setDoc(participantDocRef, {
            id: activeUid,
            clientId: activeUid,
            userId: activeUid,
            name: cleanName,
            role,
            isHost: amHost,
            joinedAt: serverTimestamp(),
            lastJoinedAt: serverTimestamp(),
            lastSeenAt: serverTimestamp(),
            lastSeen: serverTimestamp(),
            leftAt: null,
            isOnline: true,
            joinCount: 1,
            fileInfo: localFileInfoRef.current,
            adPlaying: false,
          });
        }
      };

      // Step 1: Write rooms/{roomId}/participants/{uid} via setDoc and AWAIT completion
      try {
        await writeSelfParticipant(existingSelfDoc, !wasAlreadyOnline);
        joinedSuccessfullyRef.current = true;
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        console.error('[Zarko Studio Participant Write Error] Failed to save participant join:', {
          code,
          roomId,
          uid: activeUid,
          err,
        });
        if (!cancelled) {
          setJoinError(`Could not join room: ${formatFirebaseError(err, 'Please try again.')}`);
        }
        return;
      }

      if (cancelled) {
        markParticipantLeftBestEffort(true);
        return;
      }

      // Step 2: AFTER participant write succeeds, increment activeParticipantCount (only if not already online)
      // and update lastActivityAt inside a transaction before starting onSnapshot listeners
      let resolvedActiveCount = Math.max(1, knownActiveCount);
      const shouldIncrementActive = !existingSelfDoc || !wasAlreadyOnline;

      try {
        resolvedActiveCount = await runTransaction(db, async (tx) => {
          const freshRoom = await tx.get(roomDocRef);
          if (!freshRoom.exists()) {
            throw new Error('Room not found.');
          }
          const d = freshRoom.data();
          if (d.isActive === false) {
            throw new Error('This room has been closed');
          }
          const currentActive =
            typeof d.activeParticipantCount === 'number' &&
            Number.isFinite(d.activeParticipantCount)
              ? Math.max(0, d.activeParticipantCount)
              : 0;
          const roomMax =
            typeof d.maxParticipants === 'number' && d.maxParticipants > 0
              ? d.maxParticipants
              : maxParticipants;

          if (shouldIncrementActive && currentActive >= roomMax) {
            throw new Error('Room is full');
          }

          const nextActive = shouldIncrementActive
            ? currentActive + 1
            : Math.max(1, currentActive);

          tx.update(roomDocRef, {
            activeParticipantCount: nextActive,
            lastActivityAt: serverTimestamp(),
          });
          return nextActive;
        });
      } catch (err) {
        const code = (err as { code?: string } | null)?.code;
        console.error('[Zarko Studio Room Update Error] Failed to update room activeParticipantCount:', {
          code,
          roomId,
          uid: activeUid,
          err,
        });
        if (err instanceof Error && err.message === 'Room is full') {
          // Roll back newly created participant status so they don't linger online in a full room
          updateDoc(participantDocRef, {
            isOnline: false,
            leftAt: serverTimestamp(),
          }).catch(() => {});
          joinedSuccessfullyRef.current = false;
          if (!cancelled) {
            setJoinError('Room is full');
          }
          return;
        }
        if (err instanceof Error && err.message === 'This room has been closed') {
          roomClosedRef.current = true;
          if (!cancelled) {
            setRoomClosed(true);
            setJoinError('This room has been closed');
          }
          return;
        }
        if (!cancelled) {
          setJoinError(`Could not join room: ${formatFirebaseError(err, 'Please try again.')}`);
        }
        return;
      }

      if (cancelled) {
        markParticipantLeftBestEffort(true);
        return;
      }

      const nextTotalCount = existingSelfDoc
        ? Math.max(knownTotalCount, 1)
        : knownTotalCount + 1;
      lastRoomTotalCountRef.current = nextTotalCount;
      lastRoomActiveCountRef.current = resolvedActiveCount;

      if (!existingSelfDoc) {
        updateDoc(roomDocRef, {
          participantCount: increment(1),
        }).catch((err) => {
          console.error('[Zarko Studio Room Count Sync Error] Failed to increment participantCount:', err);
        });
      }

      // Now that join writes succeeded, seed room state and start real-time listeners
      roomStateRef.current = seedState;
      setRoomState(seedState);

      setConnectionStatus('connected');

      // 30-second heartbeat updating lastSeenAt
      heartbeatTimer = setInterval(() => {
        updateDoc(participantDocRef, {
          lastSeenAt: serverTimestamp(),
          lastSeen: serverTimestamp(),
          isOnline: true,
        })
          .then(() => {
            if (!cancelled && navigator.onLine) {
              setConnectionStatus('connected');
            }
          })
          .catch((err) => {
            const code = (err as { code?: string } | null)?.code;
            console.error('[Zarko Studio Heartbeat Error]', { code, err });
            if (!cancelled) {
              setConnectionStatus('reconnecting');
            }
          });
      }, HEARTBEAT_INTERVAL_MS);

      const reconcileParticipants = (rawList: Participant[], isCommittedSnapshot = true) => {
        const selfDoc = rawList.find((p) => p.id === activeUid);
        const selfPing = selfDoc?.lastSeenAt ?? selfDoc?.lastSeen;
        if (isCommittedSnapshot && selfPing && selfPing > 0) {
          serverClockOffsetRef.current = selfPing - Date.now();
        }
        const serverNow = Date.now() + serverClockOffsetRef.current;
        rawParticipantsRef.current = rawList;

        const activeParticipants = rawList.filter((p) => {
          if (p.id === activeUid) return true;
          if (!p.isOnline) return false;
          const refTime = p.lastSeenAt ?? p.lastSeen ?? p.lastJoinedAt;
          if (typeof refTime === 'number' && refTime > 0) {
            return serverNow - refTime <= STALE_PARTICIPANT_MS;
          }
          return true;
        });

        const base = roomStateRef.current || seedState;
        let nextHostId = base.hostId;
        if (
          activeParticipants.length > 0 &&
          !activeParticipants.some((p) => p.id === nextHostId)
        ) {
          const promoted = activeParticipants[0];
          nextHostId = promoted.id;
          if (promoted.id === activeUid) {
            updateDoc(roomDocRef, { hostId: activeUid }).catch((err) => {
              console.error('[Zarko Studio Host Promote Error] Failed to update room hostId:', err);
            });
            updateDoc(participantDocRef, { role: 'host', isHost: true }).catch((err) => {
              console.error('[Zarko Studio Host Promote Error] Failed to update participant role:', err);
            });
          }
        }

        if (
          isCommittedSnapshot &&
          joinedSuccessfullyRef.current &&
          activeParticipants.length > 0 &&
          nextHostId === activeUid &&
          (rawList.length !== lastRoomTotalCountRef.current ||
            activeParticipants.length !== lastRoomActiveCountRef.current)
        ) {
          lastRoomTotalCountRef.current = rawList.length;
          lastRoomActiveCountRef.current = activeParticipants.length;
          updateDoc(roomDocRef, {
            participantCount: rawList.length,
            activeParticipantCount: activeParticipants.length,
          }).catch((err) => {
            console.error('[Zarko Studio Room Count Sync Error]', err);
          });
        }

        const normalizedParticipants = activeParticipants.map((p) => ({
          ...p,
          isHost: p.id === nextHostId,
          role: (p.id === nextHostId ? 'host' : p.role) as ParticipantRole,
        }));

        const next: RoomState = {
          ...base,
          hostId: nextHostId,
          participants: normalizedParticipants,
        };
        roomStateRef.current = next;
        setRoomState(next);
      };

      stalenessTimer = setInterval(() => {
        if (rawParticipantsRef.current.length > 0) {
          reconcileParticipants(rawParticipantsRef.current, false);
        }
      }, HEARTBEAT_INTERVAL_MS);

      const ensureSelfParticipantThenRetry = (
        label: string,
        attempt: number,
        retryFn: (nextAttempt: number) => void
      ) => {
        if (cancelled || cleanedUpRef.current || roomClosedRef.current || attempt >= 2) {
          setNotice(
            `Firestore permission denied while listening to ${label}. Check Firestore security rules.`
          );
          return;
        }
        const timer = setTimeout(async () => {
          if (cancelled || cleanedUpRef.current || roomClosedRef.current) return;
          try {
            const snap = await getDoc(participantDocRef);
            if (!snap.exists()) {
              await writeSelfParticipant(false);
            }
          } catch (ensureErr) {
            console.error(
              `[Zarko Studio Retry Error] Could not verify participant before retrying ${label}:`,
              ensureErr
            );
          }
          if (!cancelled && !cleanedUpRef.current) {
            retryFn(attempt + 1);
          }
        }, 500 * (attempt + 1));
        retryTimers.push(timer);
      };

      // Step 2: Now that participants/{uid} exists on the server, attach all onSnapshot listeners

      // 2A. Room state listener (mode, file playback, and YouTube playback)
      const attachRoomListener = (attempt = 0) => {
        if (cancelled || cleanedUpRef.current) return;
        const unsubRoom = onSnapshot(
          roomDocRef,
          (snap) => {
            if (!snap.exists()) {
              setJoinError('Room not found.');
              return;
            }
            const rawRoom = snap.data({ serverTimestamps: 'estimate' });
            if (rawRoom?.isActive === false) {
              roomClosedRef.current = true;
              setRoomClosed(true);
              setJoinError('This room has been closed');
              return;
            }
            setConnectionStatus(navigator.onLine ? 'connected' : 'reconnecting');

            // Ignore local uncommitted writes
            if (snap.metadata.hasPendingWrites) {
              return;
            }

            const base = roomStateRef.current || seedState;
            const nextHostId = typeof rawRoom.hostId === 'string' ? rawRoom.hostId : base.hostId;
            const nextMode: WatchMode = rawRoom.mode === 'youtube' ? 'youtube' : 'file';
            const nextStatus: RoomStatus = rawRoom.status === 'ended' ? 'ended' : 'active';
            const modeUpdatedBy =
              typeof rawRoom.modeUpdatedBy === 'string' ? rawRoom.modeUpdatedBy : '';
            const modeUpdatedByName =
              typeof rawRoom.modeUpdatedByName === 'string' ? rawRoom.modeUpdatedByName : 'Partner';

            const partnerCount = base.participants.filter((p) => p.id !== activeUid).length;

            // Check mode switch
            let changed =
              nextHostId !== base.hostId || nextMode !== base.mode || nextStatus !== base.status;
            if (nextMode !== base.mode && modeUpdatedBy && modeUpdatedBy !== activeUid) {
              const actorLabel = partnerCount > 1 ? modeUpdatedByName : 'Partner';
              showToast(
                nextMode === 'youtube'
                  ? `${actorLabel} switched to Watch YouTube Link`
                  : `${actorLabel} switched to Watch from File`
              );
            }

            // Check File Mode playback update (ignore self writes via updatedBy)
            let resolvedPlayback = base.playback;
            const nextPlayback = parsePlayback(rawRoom.playback);
            if (nextPlayback.updatedBy && nextPlayback.updatedBy === activeUid) {
              seenUpdateIdsRef.current.add(nextPlayback.updateId);
              if (nextPlayback.seq >= lastAppliedSeqRef.current) {
                lastAppliedSeqRef.current = nextPlayback.seq;
                lastAppliedUpdatedAtRef.current = nextPlayback.updatedAt;
              }
            } else {
              const alreadyApplied =
                Boolean(nextPlayback.updateId) &&
                seenUpdateIdsRef.current.has(nextPlayback.updateId);
              const isOlderSeq = nextPlayback.seq < lastAppliedSeqRef.current;

              if (!alreadyApplied && !isOlderSeq) {
                seenUpdateIdsRef.current.add(nextPlayback.updateId);
                lastAppliedSeqRef.current = nextPlayback.seq;
                lastAppliedUpdatedAtRef.current = nextPlayback.updatedAt;
                resolvedPlayback = nextPlayback;
                changed = true;

                if (
                  nextMode === 'file' &&
                  nextPlayback.updatedBy &&
                  nextPlayback.updatedBy !== activeUid
                ) {
                  const actorLabel = partnerCount > 1 ? nextPlayback.updatedByName : 'Partner';
                  if (nextPlayback.action === 'play') {
                    showToast(`${actorLabel} played`);
                  } else if (nextPlayback.action === 'pause') {
                    showToast(`${actorLabel} paused`);
                  } else if (nextPlayback.action === 'seek') {
                    showToast(`${actorLabel} jumped to ${formatShortTime(nextPlayback.currentTime)}`);
                  } else if (nextPlayback.action === 'rate') {
                    showToast(`${actorLabel} set speed to ${nextPlayback.playbackRate}x`);
                  }
                }
              }
            }

            // Check YouTube Mode playback update (ignore self writes via updatedBy)
            let resolvedYtPlayback = base.ytPlayback;
            const nextYtPlayback = parseYouTubePlayback(rawRoom.ytPlayback);
            if (nextYtPlayback.updatedBy && nextYtPlayback.updatedBy === activeUid) {
              seenYtUpdateIdsRef.current.add(nextYtPlayback.updateId);
              if (nextYtPlayback.seq >= lastAppliedYtSeqRef.current) {
                lastAppliedYtSeqRef.current = nextYtPlayback.seq;
                lastAppliedYtUpdatedAtRef.current = nextYtPlayback.updatedAt;
              }
            } else {
              const alreadyAppliedYt =
                Boolean(nextYtPlayback.updateId) &&
                seenYtUpdateIdsRef.current.has(nextYtPlayback.updateId);
              const isOlderYtSeq = nextYtPlayback.seq < lastAppliedYtSeqRef.current;

              if (!alreadyAppliedYt && !isOlderYtSeq) {
                seenYtUpdateIdsRef.current.add(nextYtPlayback.updateId);
                lastAppliedYtSeqRef.current = nextYtPlayback.seq;
                lastAppliedYtUpdatedAtRef.current = nextYtPlayback.updatedAt;
                resolvedYtPlayback = nextYtPlayback;
                changed = true;

                if (
                  nextMode === 'youtube' &&
                  nextYtPlayback.updatedBy &&
                  nextYtPlayback.updatedBy !== activeUid
                ) {
                  const actorLabel = partnerCount > 1 ? nextYtPlayback.updatedByName : 'Partner';
                  if (nextYtPlayback.action === 'load') {
                    showToast(`${actorLabel} loaded a YouTube video`);
                  } else if (nextYtPlayback.action === 'play') {
                    showToast(`${actorLabel} played`);
                  } else if (nextYtPlayback.action === 'pause') {
                    showToast(`${actorLabel} paused`);
                  } else if (nextYtPlayback.action === 'seek') {
                    showToast(`${actorLabel} jumped to ${formatShortTime(nextYtPlayback.currentTime)}`);
                  } else if (nextYtPlayback.action === 'rate') {
                    showToast(`${actorLabel} set speed to ${nextYtPlayback.playbackRate}x`);
                  }
                }
              }
            }

            if (!changed) return;

            const next: RoomState = {
              ...base,
              hostId: nextHostId,
              status: nextStatus,
              mode: nextMode,
              playback: resolvedPlayback,
              ytPlayback: resolvedYtPlayback,
            };
            roomStateRef.current = next;
            setRoomState(next);
          },
          (err) => {
            const code = (err as { code?: string } | null)?.code;
            console.error('[Zarko Studio Room Snapshot Error]', { code, err });
            setConnectionStatus('reconnecting');
            if (code === 'permission-denied') {
              ensureSelfParticipantThenRetry('room state', attempt, attachRoomListener);
            }
          }
        );
        unsubscribers.push(unsubRoom);
      };

      // 2B. Participants listener (read entire sub-collection without Firestore orderBy so no doc is ever omitted)
      const attachParticipantsListener = (attempt = 0) => {
        if (cancelled || cleanedUpRef.current) return;
        const participantsRef = collection(db, 'rooms', roomId, 'participants');
        const unsubParticipants = onSnapshot(
          participantsRef,
          (snap) => {
            setConnectionStatus(navigator.onLine ? 'connected' : 'reconnecting');
            const rawList: Participant[] = snap.docs
              .map((d) => {
                const raw = d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>;
                const joinedAtMs = parseTimestampMs(raw.joinedAt) ?? Date.now();
                const lastJoinedAtMs = parseTimestampMs(raw.lastJoinedAt) ?? joinedAtMs;
                const lastSeenAtMs =
                  parseTimestampMs(raw.lastSeenAt) ??
                  parseTimestampMs(raw.lastSeen) ??
                  (d.id === activeUid ? Date.now() + serverClockOffsetRef.current : undefined);
                const leftAtMs = parseTimestampMs(raw.leftAt);
                const parsedRole: ParticipantRole =
                  raw.role === 'host' || raw.isHost ? 'host' : 'guest';

                return {
                  id: d.id,
                  clientId: typeof raw.clientId === 'string' ? raw.clientId : d.id,
                  name: typeof raw.name === 'string' ? raw.name : 'Guest',
                  role: parsedRole,
                  isHost: parsedRole === 'host',
                  joinedAt: joinedAtMs,
                  lastJoinedAt: lastJoinedAtMs,
                  lastSeenAt: lastSeenAtMs,
                  lastSeen: lastSeenAtMs,
                  leftAt: leftAtMs,
                  isOnline: raw.isOnline !== false,
                  joinCount:
                    typeof raw.joinCount === 'number' && Number.isFinite(raw.joinCount)
                      ? raw.joinCount
                      : 1,
                  fileInfo: parseFileInfo(raw.fileInfo),
                  adPlaying: Boolean(raw.adPlaying),
                };
              })
              .sort((a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id));
            reconcileParticipants(rawList, !snap.metadata.hasPendingWrites);
          },
          (err) => {
            const code = (err as { code?: string } | null)?.code;
            console.error('[Zarko Studio Participants Snapshot Error]', { code, roomId, err });
            setConnectionStatus('reconnecting');
            if (code === 'permission-denied') {
              ensureSelfParticipantThenRetry('participants', attempt, attachParticipantsListener);
            }
          }
        );
        unsubscribers.push(unsubParticipants);
      };

      // 2C. Messages listener
      const attachMessagesListener = (attempt = 0) => {
        if (cancelled || cleanedUpRef.current) return;
        const messagesQuery = query(
          collection(db, 'rooms', roomId, 'messages'),
          orderBy('createdAt', 'asc'),
          limitToLast(250)
        );
        const unsubMessages = onSnapshot(
          messagesQuery,
          (snap) => {
            setChatError(null);
            const nextMessages: ChatMessage[] = snap.docs
              .map((d) => {
                const m = d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>;
                const senderClientId =
                  typeof m.senderClientId === 'string'
                    ? m.senderClientId
                    : typeof m.senderId === 'string'
                      ? m.senderId
                      : '';
                const createdMs =
                  parseTimestampMs(m.createdAt) ??
                  (typeof m.timestamp === 'number' ? m.timestamp : Date.now());
                return {
                  id: d.id,
                  senderId: senderClientId,
                  senderClientId,
                  senderName: typeof m.senderName === 'string' ? m.senderName : 'Guest',
                  text: typeof m.text === 'string' ? m.text : '',
                  timestamp: createdMs,
                };
              })
              .sort((a, b) => a.timestamp - b.timestamp);

            if (!initialMessagesLoadedRef.current) {
              nextMessages.forEach((m) => seenMessageIdsRef.current.add(m.id));
              initialMessagesLoadedRef.current = true;
            } else {
              let newUnread = 0;
              for (const m of nextMessages) {
                if (!seenMessageIdsRef.current.has(m.id)) {
                  seenMessageIdsRef.current.add(m.id);
                  if (!isChatVisibleRef.current && m.senderClientId !== activeUid) {
                    newUnread += 1;
                  }
                }
              }
              if (newUnread > 0) {
                setUnreadCount((c) => c + newUnread);
              }
            }

            const base = roomStateRef.current || seedState;
            const next: RoomState = { ...base, messages: nextMessages };
            roomStateRef.current = next;
            setRoomState(next);
          },
          (err) => {
            const code = (err as { code?: string } | null)?.code;
            console.error('[Zarko Studio Chat Snapshot Error]', { code, err });
            setChatError(formatFirebaseError(err, 'Unable to load chat history.'));
            setConnectionStatus('reconnecting');
            if (code === 'permission-denied') {
              ensureSelfParticipantThenRetry('chat', attempt, attachMessagesListener);
            }
          }
        );
        unsubscribers.push(unsubMessages);
      };

      attachRoomListener();
      attachParticipantsListener();
      attachMessagesListener();
    };

    init();

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handleBeforeUnload);
      window.removeEventListener('pagehide', handlePageHide);
      cleanupAll();
    };
  }, [roomId, participantId, showToast]);

  const reportLocalFile = useCallback(
    async (fileInfo: ParticipantFileInfo | null) => {
      const uid = effectiveIdRef.current;
      localFileInfoRef.current = fileInfo;
      try {
        await updateDoc(doc(db, 'rooms', roomId, 'participants', uid), {
          fileInfo,
          lastSeenAt: serverTimestamp(),
          lastSeen: serverTimestamp(),
        });
      } catch (err) {
        console.error('[Zarko Studio Participant Error] Failed to update fileInfo:', err);
        setNotice(formatFirebaseError(err, 'Unable to share file info with the room.'));
      }
    },
    [roomId]
  );

  const setAdPlayingState = useCallback(
    async (adPlaying: boolean) => {
      const uid = effectiveIdRef.current;
      if (localAdPlayingRef.current === adPlaying) return;
      localAdPlayingRef.current = adPlaying;
      try {
        await updateDoc(doc(db, 'rooms', roomId, 'participants', uid), {
          adPlaying,
          lastSeenAt: serverTimestamp(),
          lastSeen: serverTimestamp(),
        });
      } catch (err) {
        console.error('[Zarko Studio Participant Update Error] Failed to update adPlaying:', err);
      }
    },
    [roomId]
  );

  const switchMode = useCallback(
    async (nextMode: WatchMode) => {
      const uid = effectiveIdRef.current;
      if (roomStateRef.current?.mode === nextMode) return;
      const cleanName = displayNameRef.current.trim().slice(0, 32) || 'Partner';

      if (roomStateRef.current) {
        const nextLocalState: RoomState = {
          ...roomStateRef.current,
          mode: nextMode,
        };
        roomStateRef.current = nextLocalState;
        setRoomState(nextLocalState);
      }

      if (nextMode === 'youtube' && localFileInfoRef.current !== null) {
        localFileInfoRef.current = null;
        updateDoc(doc(db, 'rooms', roomId, 'participants', uid), {
          fileInfo: null,
          adPlaying: false,
        }).catch((err) => {
          console.error('[Zarko Studio Participant Update Error] Failed to clear fileInfo:', err);
        });
      } else if (nextMode === 'file' && localAdPlayingRef.current) {
        localAdPlayingRef.current = false;
        updateDoc(doc(db, 'rooms', roomId, 'participants', uid), {
          adPlaying: false,
        }).catch((err) => {
          console.error('[Zarko Studio Participant Update Error] Failed to clear adPlaying:', err);
        });
      }

      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          mode: nextMode,
          modeUpdatedBy: uid,
          modeUpdatedByName: cleanName,
          lastActivityAt: serverTimestamp(),
        });
      } catch (err) {
        console.error('[Zarko Studio Room Error] Failed to switch mode:', err);
        setNotice(formatFirebaseError(err, 'Unable to switch watch mode right now.'));
      }
    },
    [roomId]
  );

  const emitPlaybackAction = useCallback(
    async (
      action: PlaybackAction,
      payload: {
        isPlaying: boolean;
        currentTime: number;
        playbackRate: number;
      }
    ) => {
      const uid = effectiveIdRef.current;
      const updateId = `${uid.slice(0, 6)}_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const nextSeq =
        Math.max(lastAppliedSeqRef.current, roomStateRef.current?.playback.seq ?? 0) + 1;
      const estimatedServerNow = Date.now() + serverClockOffsetRef.current;
      const cleanName = displayNameRef.current.trim().slice(0, 32) || 'Partner';
      const clampedTime = Math.max(0, payload.currentTime);

      seenUpdateIdsRef.current.add(updateId);
      lastAppliedSeqRef.current = nextSeq;
      lastAppliedUpdatedAtRef.current = estimatedServerNow;

      if (roomStateRef.current) {
        const nextLocalState: RoomState = {
          ...roomStateRef.current,
          playback: {
            action,
            currentTime: clampedTime,
            isPlaying: payload.isPlaying,
            playbackRate: payload.playbackRate,
            updatedBy: uid,
            updatedByName: cleanName,
            updateId,
            updatedAt: estimatedServerNow,
            seq: nextSeq,
          },
        };
        roomStateRef.current = nextLocalState;
        setRoomState(nextLocalState);
      }

      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          lastActivityAt: serverTimestamp(),
          playback: {
            action,
            currentTime: clampedTime,
            isPlaying: payload.isPlaying,
            playbackRate: payload.playbackRate,
            updatedBy: uid,
            updatedByName: cleanName,
            updateId,
            updatedAt: serverTimestamp(),
            seq: nextSeq,
          },
        });
      } catch (err) {
        console.error('[Zarko Studio Sync Error] Failed to write playback state:', err);
        setNotice(formatFirebaseError(err, 'Unable to sync playback right now.'));
      }
    },
    [roomId]
  );

  const emitYouTubeAction = useCallback(
    async (
      action: YouTubeAction,
      payload: {
        videoId: string;
        isPlaying: boolean;
        currentTime: number;
        playbackRate: number;
      }
    ) => {
      const uid = effectiveIdRef.current;
      const updateId = `${uid.slice(0, 6)}_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const nextSeq =
        Math.max(lastAppliedYtSeqRef.current, roomStateRef.current?.ytPlayback.seq ?? 0) + 1;
      const estimatedServerNow = Date.now() + serverClockOffsetRef.current;
      const cleanName = displayNameRef.current.trim().slice(0, 32) || 'Partner';
      const clampedTime = Math.max(0, payload.currentTime);

      seenYtUpdateIdsRef.current.add(updateId);
      lastAppliedYtSeqRef.current = nextSeq;
      lastAppliedYtUpdatedAtRef.current = estimatedServerNow;

      if (roomStateRef.current) {
        const nextLocalState: RoomState = {
          ...roomStateRef.current,
          ytPlayback: {
            action,
            videoId: payload.videoId,
            currentTime: clampedTime,
            isPlaying: payload.isPlaying,
            playbackRate: payload.playbackRate,
            updatedBy: uid,
            updatedByName: cleanName,
            updateId,
            updatedAt: estimatedServerNow,
            seq: nextSeq,
          },
        };
        roomStateRef.current = nextLocalState;
        setRoomState(nextLocalState);
      }

      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          lastActivityAt: serverTimestamp(),
          ytPlayback: {
            action,
            videoId: payload.videoId,
            currentTime: clampedTime,
            isPlaying: payload.isPlaying,
            playbackRate: payload.playbackRate,
            updatedBy: uid,
            updatedByName: cleanName,
            updateId,
            updatedAt: serverTimestamp(),
            seq: nextSeq,
          },
        });
      } catch (err) {
        console.error('[Zarko Studio YouTube Sync Error] Failed to write playback state:', err);
        setNotice(formatFirebaseError(err, 'Unable to sync YouTube playback right now.'));
      }
    },
    [roomId]
  );

  const sendChatMessage = useCallback(
    async (text: string): Promise<boolean> => {
      const trimmed = text.trim().slice(0, 1000);
      if (!trimmed) return false;
      const cleanName = displayNameRef.current.trim().slice(0, 32) || 'Guest';
      setChatError(null);
      try {
        const user = await ensureSignedIn();
        if (!user) {
          console.error(
            '[Zarko Studio Chat Error] User is not signed in. Enable Anonymous Auth in Firebase Console.'
          );
        }
        const senderUid = user?.uid || effectiveIdRef.current;
        await addDoc(collection(db, 'rooms', roomId, 'messages'), {
          text: trimmed,
          senderName: cleanName,
          senderId: senderUid,
          senderClientId: senderUid,
          senderUid,
          createdAt: serverTimestamp(),
        });
        updateDoc(doc(db, 'rooms', roomId), {
          lastActivityAt: serverTimestamp(),
        }).catch((err) => {
          console.error('[Zarko Studio Room Update Error] Failed to update lastActivityAt:', err);
        });
        return true;
      } catch (err) {
        console.error('[Zarko Studio Chat Error] Failed to save chat message:', err);
        setChatError(formatFirebaseError(err, 'Failed to save message. Please try again.'));
        return false;
      }
    },
    [roomId]
  );

  const leaveRoom = useCallback(async () => {
    if (leftExplicitlyRef.current || roomClosedRef.current) return;
    leftExplicitlyRef.current = true;
    leftMarkedRef.current = true;
    const uid = effectiveIdRef.current;
    const roomDocRef = doc(db, 'rooms', roomId);
    const participantDocRef = doc(db, 'rooms', roomId, 'participants', uid);

    try {
      await updateDoc(participantDocRef, {
        isOnline: false,
        leftAt: serverTimestamp(),
        lastSeenAt: serverTimestamp(),
        lastSeen: serverTimestamp(),
        adPlaying: false,
      });

      await runTransaction(db, async (tx) => {
        const snap = await tx.get(roomDocRef);
        if (!snap.exists()) return;
        const cur = snap.data().activeParticipantCount;
        const nextActive =
          typeof cur === 'number' && Number.isFinite(cur) ? Math.max(0, cur - 1) : 0;
        tx.update(roomDocRef, {
          activeParticipantCount: nextActive,
          lastActivityAt: serverTimestamp(),
        });
      });
    } catch (err) {
      console.error('[Zarko Studio Room Error] Failed during room leave cleanup:', err);
    }
  }, [roomId]);

  const participants = roomState?.participants || [];
  const me = participants.find((p) => p.id === effectiveId);
  const partners = useMemo(
    () => participants.filter((p) => p.id !== effectiveId),
    [participants, effectiveId]
  );
  const partnerOnline = partners.length > 0;
  const partnerAdPlaying = partners.some((p) => Boolean(p.adPlaying));
  const bothReady =
    participants.length >= 2 && participants.every((p) => Boolean(p.fileInfo?.ready));

  const fileMismatchWarning = useMemo(() => {
    const myFile = me?.fileInfo;
    if (!myFile?.ready) return null;
    for (const partner of partners) {
      const pFile = partner.fileInfo;
      if (!pFile?.ready) continue;
      const durationDiffers =
        myFile.duration > 0 &&
        pFile.duration > 0 &&
        Math.abs(myFile.duration - pFile.duration) > 3;
      const maxSize = Math.max(myFile.size, pFile.size, 1);
      const sizeDiffers = Math.abs(myFile.size - pFile.size) / maxSize > 0.05;
      if (durationDiffers || sizeDiffers) {
        return 'Your partner may have a different file or version. Sync may not be perfect.';
      }
    }
    return null;
  }, [me?.fileInfo, partners]);

  return {
    selfId: effectiveId,
    isHost: Boolean(me?.isHost || roomState?.hostId === effectiveId),
    mode: roomState?.mode ?? 'file',
    joinError,
    roomClosed,
    roomState,
    participants,
    me,
    partners,
    partnerOnline,
    partnerAdPlaying,
    bothReady,
    fileMismatchWarning,
    unreadCount,
    isOnline,
    connectionStatus,
    notice,
    clearNotice: () => setNotice(null),
    chatError,
    clearChatError: () => setChatError(null),
    partnerToast,
    clearPartnerToast: () => setPartnerToast(null),
    reportLocalFile,
    setAdPlayingState,
    switchMode,
    emitPlaybackAction,
    emitYouTubeAction,
    sendChatMessage,
    leaveRoom,
  };
}
