import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limitToLast,
  onSnapshot,
  orderBy,
  query,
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
  PlaybackAction,
  PlaybackState,
  RoomState,
  WatchMode,
  YouTubeAction,
  YouTubePlaybackState,
} from '../../shared/types';
import { db, firebaseConfig, formatFirebaseError } from '../lib/firebase';
import { countActiveParticipants, MAX_ROOM_PARTICIPANTS } from '../lib/roomService';

interface UseWatchPartyOptions {
  roomId: string;
  displayName: string;
  participantId: string;
  isChatVisible: boolean;
}

const HEARTBEAT_INTERVAL_MS = 10_000;
const STALE_PARTICIPANT_MS = 30_000;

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

function buildParticipantRestDeleteUrl(roomId: string, participantId: string): string {
  const projectId = encodeURIComponent(firebaseConfig.projectId);
  const apiKey = encodeURIComponent(firebaseConfig.apiKey);
  const rId = encodeURIComponent(roomId);
  const pId = encodeURIComponent(participantId);
  return `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/rooms/${rId}/participants/${pId}?key=${apiKey}`;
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
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [partnerToast, setPartnerToast] = useState<string | null>(null);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'reconnecting'>(
    'connected'
  );

  const displayNameRef = useRef(displayName);
  displayNameRef.current = displayName;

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
  const localFileInfoRef = useRef<ParticipantFileInfo | null>(null);
  const localAdPlayingRef = useRef<boolean>(false);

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
    };
    const handleOffline = () => {
      setIsOnline(false);
      setConnectionStatus('reconnecting');
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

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
    let heartbeatTimer: ReturnType<typeof setInterval> | undefined;
    let stalenessTimer: ReturnType<typeof setInterval> | undefined;

    const participantDocRef = doc(db, 'rooms', roomId, 'participants', participantId);
    const roomDocRef = doc(db, 'rooms', roomId);

    const removeParticipantBestEffort = (useKeepaliveFetch = false) => {
      deleteDoc(participantDocRef).catch(() => {});
      if (useKeepaliveFetch && typeof fetch === 'function') {
        try {
          fetch(buildParticipantRestDeleteUrl(roomId, participantId), {
            method: 'DELETE',
            keepalive: true,
          }).catch(() => {});
        } catch {
          // ignore network errors during unload
        }
      }
    };

    const cleanupAll = () => {
      if (cleanedUpRef.current) return;
      cleanedUpRef.current = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (stalenessTimer) clearInterval(stalenessTimer);
      unsubscribers.forEach((u) => {
        try {
          u();
        } catch {
          // ignore
        }
      });
      removeParticipantBestEffort(true);
    };

    const handlePageHideOrUnload = () => {
      removeParticipantBestEffort(true);
    };

    window.addEventListener('beforeunload', handlePageHideOrUnload);
    window.addEventListener('pagehide', handlePageHideOrUnload);

    const init = async () => {
      let roomSnap;
      try {
        roomSnap = await getDoc(roomDocRef);
      } catch (err) {
        if (!cancelled) {
          setJoinError(formatFirebaseError(err, 'Unable to connect to the room.'));
        }
        return;
      }

      if (cancelled) return;
      if (!roomSnap.exists() || roomSnap.data()?.active === false) {
        setJoinError('Room not found.');
        return;
      }

      const initialRoomData = roomSnap.data();
      const maxParticipants =
        typeof initialRoomData.maxParticipants === 'number' && initialRoomData.maxParticipants > 0
          ? initialRoomData.maxParticipants
          : MAX_ROOM_PARTICIPANTS;

      try {
        const existingSnap = await getDocs(collection(db, 'rooms', roomId, 'participants'));
        if (cancelled) return;
        const activeOthers = countActiveParticipants(existingSnap.docs, participantId);
        if (activeOthers >= maxParticipants) {
          setJoinError('Room is full');
          return;
        }
      } catch {
        // Proceed if participant pre-check is temporarily unavailable
      }

      const amHost = initialRoomData.hostId === participantId;
      const initialMode: WatchMode = initialRoomData.mode === 'youtube' ? 'youtube' : 'file';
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
        hostId: typeof initialRoomData.hostId === 'string' ? initialRoomData.hostId : participantId,
        mode: initialMode,
        participants: [],
        playback: initialPlayback,
        ytPlayback: initialYtPlayback,
        messages: [],
      };
      roomStateRef.current = seedState;
      setRoomState(seedState);

      try {
        await setDoc(participantDocRef, {
          id: participantId,
          name: displayNameRef.current.trim().slice(0, 32) || 'Guest',
          isHost: amHost,
          joinedAt: Date.now(),
          lastSeen: serverTimestamp(),
          fileInfo: localFileInfoRef.current,
          adPlaying: false,
        });
      } catch (err) {
        if (!cancelled) {
          setJoinError(formatFirebaseError(err, 'Unable to join this room.'));
        }
        return;
      }

      if (cancelled) {
        removeParticipantBestEffort(true);
        return;
      }

      setConnectionStatus('connected');

      heartbeatTimer = setInterval(() => {
        updateDoc(participantDocRef, { lastSeen: serverTimestamp() })
          .then(() => {
            if (!cancelled && navigator.onLine) {
              setConnectionStatus('connected');
            }
          })
          .catch(() => {
            if (!cancelled) {
              setConnectionStatus('reconnecting');
            }
          });
      }, HEARTBEAT_INTERVAL_MS);

      const reconcileParticipants = (rawList: Participant[], isCommittedSnapshot = true) => {
        const selfDoc = rawList.find((p) => p.id === participantId);
        if (
          isCommittedSnapshot &&
          selfDoc &&
          typeof selfDoc.lastSeen === 'number' &&
          selfDoc.lastSeen > 0
        ) {
          serverClockOffsetRef.current = selfDoc.lastSeen - Date.now();
        }
        const serverNow = Date.now() + serverClockOffsetRef.current;
        rawParticipantsRef.current = rawList;

        const activeParticipants = rawList.filter((p) => {
          if (p.id === participantId) return true;
          if (typeof p.lastSeen === 'number' && p.lastSeen > 0) {
            return serverNow - p.lastSeen <= STALE_PARTICIPANT_MS;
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
          if (promoted.id === participantId) {
            updateDoc(roomDocRef, { hostId: participantId }).catch(() => {});
            updateDoc(participantDocRef, { isHost: true }).catch(() => {});
          }
        }

        const normalizedParticipants = activeParticipants.map((p) => ({
          ...p,
          isHost: p.id === nextHostId,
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

      // ONE shared room state listener per room (handles mode, file playback, and YouTube playback)
      const unsubRoom = onSnapshot(
        roomDocRef,
        (snap) => {
          if (!snap.exists() || snap.data()?.active === false) {
            setJoinError('Room not found.');
            return;
          }
          setConnectionStatus(navigator.onLine ? 'connected' : 'reconnecting');

          // Ignore local uncommitted writes
          if (snap.metadata.hasPendingWrites) {
            return;
          }

          const data = snap.data({ serverTimestamps: 'estimate' });
          const base = roomStateRef.current || seedState;
          const nextHostId = typeof data.hostId === 'string' ? data.hostId : base.hostId;
          const nextMode: WatchMode = data.mode === 'youtube' ? 'youtube' : 'file';
          const modeUpdatedBy =
            typeof data.modeUpdatedBy === 'string' ? data.modeUpdatedBy : '';
          const modeUpdatedByName =
            typeof data.modeUpdatedByName === 'string' ? data.modeUpdatedByName : 'Partner';

          const partnerCount = base.participants.filter((p) => p.id !== participantId).length;

          // Check mode switch
          let changed = nextHostId !== base.hostId || nextMode !== base.mode;
          if (nextMode !== base.mode && modeUpdatedBy && modeUpdatedBy !== participantId) {
            const actorLabel = partnerCount > 1 ? modeUpdatedByName : 'Partner';
            showToast(
              nextMode === 'youtube'
                ? `${actorLabel} switched to Watch YouTube Link`
                : `${actorLabel} switched to Watch from File`
            );
          }

          // Check File Mode playback update
          let resolvedPlayback = base.playback;
          const nextPlayback = parsePlayback(data.playback);
          if (nextPlayback.updatedBy && nextPlayback.updatedBy === participantId) {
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
            const isSameSeqOlderTime =
              nextPlayback.seq === lastAppliedSeqRef.current &&
              nextPlayback.action !== 'init' &&
              nextPlayback.updatedAt <= lastAppliedUpdatedAtRef.current;

            if (!alreadyApplied && !isOlderSeq && !isSameSeqOlderTime) {
              seenUpdateIdsRef.current.add(nextPlayback.updateId);
              lastAppliedSeqRef.current = nextPlayback.seq;
              lastAppliedUpdatedAtRef.current = nextPlayback.updatedAt;
              resolvedPlayback = nextPlayback;
              changed = true;

              if (
                nextMode === 'file' &&
                nextPlayback.updatedBy &&
                nextPlayback.updatedBy !== participantId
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

          // Check YouTube Mode playback update
          let resolvedYtPlayback = base.ytPlayback;
          const nextYtPlayback = parseYouTubePlayback(data.ytPlayback);
          if (nextYtPlayback.updatedBy && nextYtPlayback.updatedBy === participantId) {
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
            const isSameYtSeqOlderTime =
              nextYtPlayback.seq === lastAppliedYtSeqRef.current &&
              nextYtPlayback.action !== 'init' &&
              nextYtPlayback.updatedAt <= lastAppliedYtUpdatedAtRef.current;

            if (!alreadyAppliedYt && !isOlderYtSeq && !isSameYtSeqOlderTime) {
              seenYtUpdateIdsRef.current.add(nextYtPlayback.updateId);
              lastAppliedYtSeqRef.current = nextYtPlayback.seq;
              lastAppliedYtUpdatedAtRef.current = nextYtPlayback.updatedAt;
              resolvedYtPlayback = nextYtPlayback;
              changed = true;

              if (
                nextMode === 'youtube' &&
                nextYtPlayback.updatedBy &&
                nextYtPlayback.updatedBy !== participantId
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
            mode: nextMode,
            playback: resolvedPlayback,
            ytPlayback: resolvedYtPlayback,
          };
          roomStateRef.current = next;
          setRoomState(next);
        },
        () => {
          setConnectionStatus('reconnecting');
        }
      );

      const participantsQuery = query(
        collection(db, 'rooms', roomId, 'participants'),
        orderBy('joinedAt', 'asc')
      );
      const unsubParticipants = onSnapshot(
        participantsQuery,
        (snap) => {
          setConnectionStatus(navigator.onLine ? 'connected' : 'reconnecting');
          const rawList: Participant[] = snap.docs.map((d) => {
            const raw = d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>;
            const parsedLastSeen = parseTimestampMs(raw.lastSeen);
            return {
              id: d.id,
              name: typeof raw.name === 'string' ? raw.name : 'Guest',
              isHost: Boolean(raw.isHost),
              joinedAt: typeof raw.joinedAt === 'number' ? raw.joinedAt : Date.now(),
              lastSeen:
                parsedLastSeen ??
                (d.id === participantId ? Date.now() + serverClockOffsetRef.current : undefined),
              fileInfo: parseFileInfo(raw.fileInfo),
              adPlaying: Boolean(raw.adPlaying),
            };
          });
          reconcileParticipants(rawList, !snap.metadata.hasPendingWrites);
        },
        () => {
          setConnectionStatus('reconnecting');
        }
      );

      const messagesQuery = query(
        collection(db, 'rooms', roomId, 'messages'),
        orderBy('timestamp', 'asc'),
        limitToLast(150)
      );
      const unsubMessages = onSnapshot(
        messagesQuery,
        (snap) => {
          const nextMessages: ChatMessage[] = snap.docs.map((d) => {
            const m = d.data() as Omit<ChatMessage, 'id'>;
            return {
              id: d.id,
              senderId: m.senderId,
              senderName: m.senderName,
              text: m.text,
              timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
            };
          });

          if (!initialMessagesLoadedRef.current) {
            nextMessages.forEach((m) => seenMessageIdsRef.current.add(m.id));
            initialMessagesLoadedRef.current = true;
          } else {
            let newUnread = 0;
            for (const m of nextMessages) {
              if (!seenMessageIdsRef.current.has(m.id)) {
                seenMessageIdsRef.current.add(m.id);
                if (!isChatVisibleRef.current && m.senderId !== participantId) {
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
        () => {
          setConnectionStatus('reconnecting');
        }
      );

      unsubscribers.push(unsubRoom, unsubParticipants, unsubMessages);
    };

    init();

    return () => {
      cancelled = true;
      window.removeEventListener('beforeunload', handlePageHideOrUnload);
      window.removeEventListener('pagehide', handlePageHideOrUnload);
      cleanupAll();
    };
  }, [roomId, participantId, showToast]);

  const reportLocalFile = useCallback(
    async (fileInfo: ParticipantFileInfo | null) => {
      localFileInfoRef.current = fileInfo;
      try {
        await updateDoc(doc(db, 'rooms', roomId, 'participants', participantId), {
          fileInfo,
          lastSeen: serverTimestamp(),
        });
      } catch (err) {
        setNotice(formatFirebaseError(err, 'Unable to share file info with the room.'));
      }
    },
    [roomId, participantId]
  );

  const setAdPlayingState = useCallback(
    async (adPlaying: boolean) => {
      if (localAdPlayingRef.current === adPlaying) return;
      localAdPlayingRef.current = adPlaying;
      try {
        await updateDoc(doc(db, 'rooms', roomId, 'participants', participantId), {
          adPlaying,
          lastSeen: serverTimestamp(),
        });
      } catch {
        // best-effort status update
      }
    },
    [roomId, participantId]
  );

  const switchMode = useCallback(
    async (nextMode: WatchMode) => {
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

      // Reset mode-specific participant flags cleanly
      if (nextMode === 'youtube' && localFileInfoRef.current !== null) {
        localFileInfoRef.current = null;
        updateDoc(doc(db, 'rooms', roomId, 'participants', participantId), {
          fileInfo: null,
          adPlaying: false,
        }).catch(() => {});
      } else if (nextMode === 'file' && localAdPlayingRef.current) {
        localAdPlayingRef.current = false;
        updateDoc(doc(db, 'rooms', roomId, 'participants', participantId), {
          adPlaying: false,
        }).catch(() => {});
      }

      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          mode: nextMode,
          modeUpdatedBy: participantId,
          modeUpdatedByName: cleanName,
        });
      } catch (err) {
        setNotice(formatFirebaseError(err, 'Unable to switch watch mode right now.'));
      }
    },
    [roomId, participantId]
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
      const updateId = `${participantId.slice(0, 6)}_${Date.now()}_${Math.random()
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

      // Optimistically update local UI playback state immediately
      if (roomStateRef.current) {
        const nextLocalState: RoomState = {
          ...roomStateRef.current,
          playback: {
            action,
            currentTime: clampedTime,
            isPlaying: payload.isPlaying,
            playbackRate: payload.playbackRate,
            updatedBy: participantId,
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
          playback: {
            action,
            currentTime: clampedTime,
            isPlaying: payload.isPlaying,
            playbackRate: payload.playbackRate,
            updatedBy: participantId,
            updatedByName: cleanName,
            updateId,
            updatedAt: serverTimestamp(),
            seq: nextSeq,
          },
        });
      } catch (err) {
        setNotice(formatFirebaseError(err, 'Unable to sync playback right now.'));
      }
    },
    [roomId, participantId]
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
      const updateId = `${participantId.slice(0, 6)}_${Date.now()}_${Math.random()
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
            updatedBy: participantId,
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
          ytPlayback: {
            action,
            videoId: payload.videoId,
            currentTime: clampedTime,
            isPlaying: payload.isPlaying,
            playbackRate: payload.playbackRate,
            updatedBy: participantId,
            updatedByName: cleanName,
            updateId,
            updatedAt: serverTimestamp(),
            seq: nextSeq,
          },
        });
      } catch (err) {
        setNotice(formatFirebaseError(err, 'Unable to sync YouTube playback right now.'));
      }
    },
    [roomId, participantId]
  );

  const sendChatMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim().slice(0, 1000);
      if (!trimmed) return;
      try {
        await addDoc(collection(db, 'rooms', roomId, 'messages'), {
          senderId: participantId,
          senderName: displayNameRef.current.trim().slice(0, 32) || 'Guest',
          text: trimmed,
          timestamp: Date.now(),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        setNotice(formatFirebaseError(err, 'Failed to send chat message.'));
      }
    },
    [participantId, roomId]
  );

  const leaveRoom = useCallback(async () => {
    if (cleanedUpRef.current) return;
    cleanedUpRef.current = true;
    try {
      await deleteDoc(doc(db, 'rooms', roomId, 'participants', participantId));
    } catch {
      // ignore cleanup error
    }
  }, [participantId, roomId]);

  const participants = roomState?.participants || [];
  const me = participants.find((p) => p.id === participantId);
  const partners = useMemo(
    () => participants.filter((p) => p.id !== participantId),
    [participants, participantId]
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
    selfId: participantId,
    isHost: Boolean(me?.isHost || roomState?.hostId === participantId),
    mode: roomState?.mode ?? 'file',
    joinError,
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
