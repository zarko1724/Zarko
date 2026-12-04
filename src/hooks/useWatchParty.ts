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
  return {
    isPlaying: Boolean(data.isPlaying),
    currentTime:
      typeof data.currentTime === 'number' && Number.isFinite(data.currentTime) && data.currentTime >= 0
        ? data.currentTime
        : typeof data.position === 'number' && Number.isFinite(data.position) && data.position >= 0
          ? data.position
          : 0,
    playbackRate:
      typeof data.playbackRate === 'number' &&
      Number.isFinite(data.playbackRate) &&
      data.playbackRate > 0
        ? data.playbackRate
        : 1,
    updatedAt: updatedAtMs,
    updatedById: typeof data.updatedById === 'string' ? data.updatedById : '',
    updatedByName: typeof data.updatedByName === 'string' ? data.updatedByName : 'Partner',
    action: (typeof data.action === 'string' ? data.action : 'init') as PlaybackAction,
    actionId: typeof data.actionId === 'string' ? data.actionId : 'init',
    seq: typeof data.seq === 'number' && Number.isFinite(data.seq) ? data.seq : 0,
    pausedForBuffer: Boolean(data.pausedForBuffer),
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
    buffering: Boolean(d.buffering),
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
  const [serverClockOffsetMs, setServerClockOffsetMs] = useState(0);
  const [clockOffsetReliable, setClockOffsetReliable] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine : true
  );
  const [connectionStatus, setConnectionStatus] = useState<'connected' | 'reconnecting'>(
    'connected'
  );

  const roomStateRef = useRef<RoomState | null>(null);
  const rawParticipantsRef = useRef<Participant[]>([]);
  const serverClockOffsetMsRef = useRef(0);
  const clockOffsetReliableRef = useRef(false);
  const isChatVisibleRef = useRef(isChatVisible);
  const seenMessageIdsRef = useRef<Set<string>>(new Set());
  const initialMessagesLoadedRef = useRef(false);
  const lastActionIdRef = useRef<string | null>(null);
  const lastAppliedSeqRef = useRef<number>(0);
  const lastAppliedUpdatedAtRef = useRef<number>(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cleanedUpRef = useRef(false);
  const localFileInfoRef = useRef<ParticipantFileInfo | null>(null);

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

  // Join room, subscribe to room + participants + messages, maintain heartbeat
  useEffect(() => {
    let cancelled = false;
    cleanedUpRef.current = false;
    seenMessageIdsRef.current.clear();
    initialMessagesLoadedRef.current = false;
    lastActionIdRef.current = null;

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
      const initialPlayback = parsePlayback(initialRoomData.playback);
      lastActionIdRef.current = initialPlayback.actionId;
      lastAppliedSeqRef.current = initialPlayback.seq;
      lastAppliedUpdatedAtRef.current = initialPlayback.updatedAt;

      const seedState: RoomState = {
        roomId,
        hostId: typeof initialRoomData.hostId === 'string' ? initialRoomData.hostId : participantId,
        participants: [],
        playback: initialPlayback,
        messages: [],
      };
      roomStateRef.current = seedState;
      setRoomState(seedState);

      try {
        await setDoc(participantDocRef, {
          id: participantId,
          name: displayName.trim().slice(0, 32) || 'Guest',
          isHost: amHost,
          joinedAt: Date.now(),
          lastSeen: serverTimestamp(),
          fileInfo: localFileInfoRef.current,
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
          const offset = selfDoc.lastSeen - Date.now();
          if (
            !clockOffsetReliableRef.current ||
            Math.abs(offset - serverClockOffsetMsRef.current) > 1500
          ) {
            serverClockOffsetMsRef.current = offset;
            setServerClockOffsetMs(offset);
          }
          if (!clockOffsetReliableRef.current) {
            clockOffsetReliableRef.current = true;
            setClockOffsetReliable(true);
          }
        }
        const serverNow = Date.now() + serverClockOffsetMsRef.current;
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

      const unsubRoom = onSnapshot(
        roomDocRef,
        (snap) => {
          if (!snap.exists() || snap.data()?.active === false) {
            setJoinError('Room not found.');
            return;
          }
          setConnectionStatus(navigator.onLine ? 'connected' : 'reconnecting');

          // Ignore local latency-compensated pending writes to avoid clock/echo jitter
          if (snap.metadata.hasPendingWrites) {
            return;
          }

          const data = snap.data({ serverTimestamps: 'estimate' });
          const nextPlayback = parsePlayback(data.playback);
          const base = roomStateRef.current || seedState;
          const nextHostId = typeof data.hostId === 'string' ? data.hostId : base.hostId;

          // Ignore our own playback writes echoed back from Firestore
          if (nextPlayback.updatedById && nextPlayback.updatedById === participantId) {
            if (nextPlayback.seq >= lastAppliedSeqRef.current) {
              lastAppliedSeqRef.current = nextPlayback.seq;
              lastAppliedUpdatedAtRef.current = nextPlayback.updatedAt;
            }
            if (nextHostId !== base.hostId) {
              const updatedHostOnly: RoomState = { ...base, hostId: nextHostId };
              roomStateRef.current = updatedHostOnly;
              setRoomState(updatedHostOnly);
            }
            return;
          }

          // Ordering: discard duplicate or stale updates
          const isDuplicateId =
            Boolean(nextPlayback.actionId) &&
            nextPlayback.actionId === lastActionIdRef.current;
          const isOlderSeq = nextPlayback.seq < lastAppliedSeqRef.current;
          const isSameSeqOlderTime =
            nextPlayback.seq === lastAppliedSeqRef.current &&
            nextPlayback.action !== 'init' &&
            nextPlayback.updatedAt <= lastAppliedUpdatedAtRef.current;

          if (isDuplicateId || isOlderSeq || isSameSeqOlderTime) {
            return;
          }

          lastActionIdRef.current = nextPlayback.actionId;
          lastAppliedSeqRef.current = nextPlayback.seq;
          lastAppliedUpdatedAtRef.current = nextPlayback.updatedAt;

          // Trigger remote partner toast when action comes from another participant
          if (nextPlayback.updatedById && nextPlayback.updatedById !== participantId) {
            const partnerCount = base.participants.filter((p) => p.id !== participantId).length;
            const actorLabel = partnerCount > 1 ? nextPlayback.updatedByName : 'Partner';
            if (nextPlayback.action === 'play') {
              showToast(`${actorLabel} played`);
            } else if (nextPlayback.action === 'pause') {
              showToast(`${actorLabel} paused`);
            } else if (nextPlayback.action === 'seek') {
              showToast(`${actorLabel} jumped to ${formatShortTime(nextPlayback.currentTime)}`);
            } else if (nextPlayback.action === 'rate') {
              showToast(`${actorLabel} set speed to ${nextPlayback.playbackRate}x`);
            } else if (nextPlayback.action === 'buffer-pause') {
              showToast(`${actorLabel} is buffering...`);
            } else if (nextPlayback.action === 'buffer-resume') {
              showToast(`${actorLabel} caught up — resumed`);
            }
          }

          const next: RoomState = {
            ...base,
            hostId: nextHostId,
            playback: nextPlayback,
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
                (d.id === participantId ? Date.now() + serverClockOffsetMsRef.current : undefined),
              fileInfo: parseFileInfo(raw.fileInfo),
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
  }, [roomId, displayName, participantId, showToast]);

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

  const setBufferingState = useCallback(
    async (buffering: boolean) => {
      const current = localFileInfoRef.current;
      if (!current) return;
      if (current.buffering === buffering) return;
      const updated: ParticipantFileInfo = { ...current, buffering };
      localFileInfoRef.current = updated;
      try {
        await updateDoc(doc(db, 'rooms', roomId, 'participants', participantId), {
          fileInfo: updated,
          lastSeen: serverTimestamp(),
        });
      } catch {
        // best-effort buffering update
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
        pausedForBuffer?: boolean;
      }
    ) => {
      const actionId = `${participantId.slice(0, 6)}_${Date.now()}_${Math.random()
        .toString(36)
        .slice(2, 6)}`;
      const nextSeq =
        Math.max(lastAppliedSeqRef.current, roomStateRef.current?.playback.seq ?? 0) + 1;
      const estimatedServerNow = Date.now() + serverClockOffsetMsRef.current;
      const cleanName = displayName.trim().slice(0, 32) || 'Partner';
      const clampedTime = Math.max(0, payload.currentTime);

      lastActionIdRef.current = actionId;
      lastAppliedSeqRef.current = nextSeq;
      lastAppliedUpdatedAtRef.current = estimatedServerNow;

      // Optimistically update local UI playback state immediately
      if (roomStateRef.current) {
        const nextLocalState: RoomState = {
          ...roomStateRef.current,
          playback: {
            isPlaying: payload.isPlaying,
            currentTime: clampedTime,
            playbackRate: payload.playbackRate,
            updatedAt: estimatedServerNow,
            updatedById: participantId,
            updatedByName: cleanName,
            action,
            actionId,
            seq: nextSeq,
            pausedForBuffer: Boolean(payload.pausedForBuffer),
          },
        };
        roomStateRef.current = nextLocalState;
        setRoomState(nextLocalState);
      }

      try {
        await updateDoc(doc(db, 'rooms', roomId), {
          playback: {
            isPlaying: payload.isPlaying,
            currentTime: clampedTime,
            playbackRate: payload.playbackRate,
            updatedAt: serverTimestamp(),
            updatedById: participantId,
            updatedByName: cleanName,
            action,
            actionId,
            seq: nextSeq,
            pausedForBuffer: Boolean(payload.pausedForBuffer),
          },
        });
      } catch (err) {
        setNotice(formatFirebaseError(err, 'Unable to sync playback right now.'));
      }
    },
    [roomId, participantId, displayName]
  );

  const sendChatMessage = useCallback(
    async (text: string) => {
      const trimmed = text.trim().slice(0, 1000);
      if (!trimmed) return;
      try {
        await addDoc(collection(db, 'rooms', roomId, 'messages'), {
          senderId: participantId,
          senderName: displayName.trim().slice(0, 32) || 'Guest',
          text: trimmed,
          timestamp: Date.now(),
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        setNotice(formatFirebaseError(err, 'Failed to send chat message.'));
      }
    },
    [displayName, participantId, roomId]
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
    joinError,
    roomState,
    participants,
    me,
    partners,
    partnerOnline,
    bothReady,
    fileMismatchWarning,
    serverClockOffsetMs,
    clockOffsetReliable,
    unreadCount,
    isOnline,
    connectionStatus,
    notice,
    clearNotice: () => setNotice(null),
    partnerToast,
    clearPartnerToast: () => setPartnerToast(null),
    reportLocalFile,
    setBufferingState,
    emitPlaybackAction,
    sendChatMessage,
    leaveRoom,
  };
}
