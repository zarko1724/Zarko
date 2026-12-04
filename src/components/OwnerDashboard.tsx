import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  LogOut,
  MessageSquare,
  Power,
  Users,
  X,
} from 'lucide-react';
import {
  collection,
  getDocs,
  onSnapshot,
  orderBy,
  query,
  Timestamp,
} from 'firebase/firestore';
import { db, formatFirebaseError, logoutOwner } from '../lib/firebase';
import {
  closeAllActiveRoomsByOwner,
  closeRoomByOwner,
  countActiveParticipants,
} from '../lib/roomService';

interface OwnerDashboardProps {
  isOpen: boolean;
  ownerEmail: string;
  onClose: () => void;
  onLoggedOut: () => void;
}

type RoomFilter = 'all' | 'active' | 'closed';

interface OwnerRoomSummary {
  id: string;
  hostName: string;
  isActive: boolean;
  createdAt: number | null;
  lastActivityAt: number | null;
  closedAt: number | null;
  participantCount: number;
  activeParticipantCount: number | null;
}

interface OwnerParticipantRecord {
  id: string;
  name: string;
  userId: string;
  role: string;
  isOnline: boolean;
  joinedAt: number | null;
  leftAt: number | null;
}

interface OwnerChatRecord {
  id: string;
  senderName: string;
  senderId: string;
  text: string;
  createdAt: number | null;
}

type ConfirmAction =
  | { type: 'single'; room: OwnerRoomSummary }
  | { type: 'all'; count: number; roomIds: string[] };

const IDLE_AUTO_CLOSE_MS = 30 * 60 * 1000;

function parseMillis(raw: unknown): number | null {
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

function formatDateTime(ms: number | null): string {
  if (!ms) return '—';
  try {
    return new Date(ms).toLocaleString([], {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '—';
  }
}

export const OwnerDashboard: React.FC<OwnerDashboardProps> = ({
  isOpen,
  ownerEmail,
  onClose,
  onLoggedOut,
}) => {
  const [rooms, setRooms] = useState<OwnerRoomSummary[]>([]);
  const [filter, setFilter] = useState<RoomFilter>('all');
  const [roomsLoading, setRoomsLoading] = useState(true);
  const [roomsError, setRoomsError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [participants, setParticipants] = useState<OwnerParticipantRecord[]>([]);
  const [messages, setMessages] = useState<OwnerChatRecord[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [closingBusy, setClosingBusy] = useState(false);
  const autoClosingIdsRef = useRef<Set<string>>(new Set());

  const selectedRoom = useMemo(
    () => (selectedRoomId ? rooms.find((r) => r.id === selectedRoomId) ?? null : null),
    [rooms, selectedRoomId]
  );

  // Real-time rooms listener (newest first by createdAt)
  useEffect(() => {
    if (!isOpen) return;
    setRoomsLoading(true);
    setRoomsError(null);

    const roomsQuery = query(
      collection(db, 'rooms'),
      orderBy('createdAt', 'desc')
    );

    const unsub = onSnapshot(
      roomsQuery,
      (snap) => {
        const list: OwnerRoomSummary[] = snap.docs
          .map((d) => {
            const raw = d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>;
            // Old rooms without isActive field are treated as active
            const isActive = raw.isActive !== false;
            return {
              id: d.id,
              hostName: typeof raw.hostName === 'string' && raw.hostName ? raw.hostName : 'Host',
              isActive,
              createdAt: parseMillis(raw.createdAt),
              lastActivityAt: parseMillis(raw.lastActivityAt),
              closedAt: parseMillis(raw.closedAt),
              participantCount:
                typeof raw.participantCount === 'number' && Number.isFinite(raw.participantCount)
                  ? raw.participantCount
                  : 0,
              activeParticipantCount:
                typeof raw.activeParticipantCount === 'number' &&
                Number.isFinite(raw.activeParticipantCount)
                  ? raw.activeParticipantCount
                  : null,
            };
          })
          .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));

        setRooms(list);
        setRoomsLoading(false);
      },
      (err) => {
        console.error('[Zarko Studio Owner Dashboard Error] Rooms listener failed:', err);
        setRoomsError(formatFirebaseError(err, 'Unable to load rooms list.'));
        setRoomsLoading(false);
      }
    );

    return () => unsub();
  }, [isOpen]);

  // Automatically close any room with no online participants for more than 30 minutes
  useEffect(() => {
    if (!isOpen || rooms.length === 0) return;

    const checkAndAutoCloseIdleRooms = async () => {
      const now = Date.now();
      for (const room of rooms) {
        if (!room.isActive) continue;
        if (autoClosingIdsRef.current.has(room.id)) continue;

        const referenceMs = room.lastActivityAt ?? room.createdAt;
        if (!referenceMs || now - referenceMs <= IDLE_AUTO_CLOSE_MS) continue;
        if (room.activeParticipantCount !== null && room.activeParticipantCount > 0) continue;

        autoClosingIdsRef.current.add(room.id);
        try {
          const pSnap = await getDocs(collection(db, 'rooms', room.id, 'participants'));
          const activeNow = countActiveParticipants(pSnap.docs);
          if (activeNow === 0) {
            await closeRoomByOwner(room.id);
          }
        } catch {
          autoClosingIdsRef.current.delete(room.id);
        }
      }
    };

    void checkAndAutoCloseIdleRooms();
    const timer = setInterval(() => {
      void checkAndAutoCloseIdleRooms();
    }, 60_000);

    return () => clearInterval(timer);
  }, [isOpen, rooms]);

  // Real-time participants + messages listeners for selected room (chronological order)
  useEffect(() => {
    if (!isOpen || !selectedRoomId) {
      setParticipants([]);
      setMessages([]);
      setDetailError(null);
      return;
    }

    setDetailLoading(true);
    setDetailError(null);

    let participantsLoaded = false;
    let messagesLoaded = false;
    const markReady = () => {
      if (participantsLoaded && messagesLoaded) {
        setDetailLoading(false);
      }
    };

    const participantsQuery = query(
      collection(db, 'rooms', selectedRoomId, 'participants'),
      orderBy('joinedAt', 'asc')
    );

    const unsubParticipants = onSnapshot(
      participantsQuery,
      (snap) => {
        const list: OwnerParticipantRecord[] = snap.docs
          .map((d) => {
            const raw = d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>;
            return {
              id: d.id,
              name: typeof raw.name === 'string' && raw.name ? raw.name : 'Guest',
              userId:
                typeof raw.userId === 'string'
                  ? raw.userId
                  : typeof raw.clientId === 'string'
                    ? raw.clientId
                    : d.id,
              role: raw.role === 'host' || raw.isHost ? 'host' : 'guest',
              isOnline: raw.isOnline !== false,
              joinedAt: parseMillis(raw.joinedAt),
              leftAt: parseMillis(raw.leftAt),
            };
          })
          .sort((a, b) => (a.joinedAt ?? 0) - (b.joinedAt ?? 0));

        setParticipants(list);
        participantsLoaded = true;
        markReady();
      },
      (err) => {
        console.error('[Zarko Studio Owner Dashboard Error] Participants listener failed:', err);
        setDetailError(formatFirebaseError(err, 'Unable to load room participants.'));
        setDetailLoading(false);
      }
    );

    const messagesQuery = query(
      collection(db, 'rooms', selectedRoomId, 'messages'),
      orderBy('createdAt', 'asc')
    );

    const unsubMessages = onSnapshot(
      messagesQuery,
      (snap) => {
        const list: OwnerChatRecord[] = snap.docs
          .map((d) => {
            const raw = d.data({ serverTimestamps: 'estimate' }) as Record<string, unknown>;
            return {
              id: d.id,
              senderName:
                typeof raw.senderName === 'string' && raw.senderName ? raw.senderName : 'Guest',
              senderId:
                typeof raw.senderId === 'string'
                  ? raw.senderId
                  : typeof raw.senderClientId === 'string'
                    ? raw.senderClientId
                    : '',
              text: typeof raw.text === 'string' ? raw.text : '',
              createdAt: parseMillis(raw.createdAt),
            };
          })
          .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));

        setMessages(list);
        messagesLoaded = true;
        markReady();
      },
      (err) => {
        console.error('[Zarko Studio Owner Dashboard Error] Messages listener failed:', err);
        setDetailError(formatFirebaseError(err, 'Unable to load chat history.'));
        setDetailLoading(false);
      }
    );

    return () => {
      unsubParticipants();
      unsubMessages();
    };
  }, [isOpen, selectedRoomId]);

  const activeRooms = useMemo(() => rooms.filter((r) => r.isActive), [rooms]);
  const closedRooms = useMemo(() => rooms.filter((r) => !r.isActive), [rooms]);
  const filteredRooms = useMemo(() => {
    if (filter === 'active') return activeRooms;
    if (filter === 'closed') return closedRooms;
    return rooms;
  }, [filter, rooms, activeRooms, closedRooms]);

  if (!isOpen) return null;

  const handleConfirmClose = async () => {
    if (!confirmAction || closingBusy) return;
    setClosingBusy(true);
    setActionError(null);
    try {
      if (confirmAction.type === 'single') {
        await closeRoomByOwner(confirmAction.room.id);
      } else {
        await closeAllActiveRoomsByOwner(confirmAction.roomIds);
      }
      setConfirmAction(null);
    } catch (err) {
      console.error('[Zarko Studio Owner Dashboard Error] Failed to close room(s):', err);
      setActionError(formatFirebaseError(err, 'Unable to close room(s).'));
      setConfirmAction(null);
    } finally {
      setClosingBusy(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logoutOwner();
      setSelectedRoomId(null);
      setConfirmAction(null);
      onLoggedOut();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 matte-canvas text-[#0D0D0D] flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-label="Owner Dashboard"
    >
      {/* Top Bar */}
      <header className="w-full max-w-6xl mx-auto px-4 sm:px-8 py-4 flex flex-wrap items-center justify-between gap-3 shrink-0 border-b border-[#0D0D0D]/15">
        <div className="flex items-center gap-3 min-w-0">
          {selectedRoom ? (
            <button
              type="button"
              onClick={() => setSelectedRoomId(null)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#0D0D0D] text-[#CBCFCD] text-xs font-medium hover:bg-[#0D0D0D]/85 transition-colors shrink-0"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Rooms</span>
            </button>
          ) : (
            <span className="w-2 h-2 rounded-full coral-glow-dot shrink-0" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <h1 className="font-display text-sm sm:text-base font-extrabold uppercase tracking-[0.1em] text-[#0D0D0D] truncate">
              {selectedRoom ? `Room ${selectedRoom.id}` : 'Owner Dashboard'}
            </h1>
            <p className="text-[11px] font-light text-[#0D0D0D]/65 truncate">
              Signed in as {ownerEmail}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={loggingOut}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full glossy-black-btn text-xs font-medium text-[#CBCFCD] transition-colors disabled:opacity-50 min-h-[36px]"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{loggingOut ? 'Logging out...' : 'Logout'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dashboard"
            className="p-2 rounded-full border border-[#0D0D0D]/30 hover:bg-[#0D0D0D]/10 text-[#0D0D0D] transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Content */}
      <main className="flex-1 min-h-0 w-full max-w-6xl mx-auto px-4 sm:px-8 py-5 overflow-y-auto">
        {actionError && (
          <div className="mb-4 rounded-2xl glossy-surface border border-[#F2644E]/60 px-4 py-3 flex items-center justify-between gap-2 text-xs text-[#F2644E]">
            <span>{actionError}</span>
            <button
              type="button"
              onClick={() => setActionError(null)}
              aria-label="Dismiss error"
              className="p-1 rounded hover:bg-[#CBCFCD]/10 text-[#CBCFCD]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {!selectedRoom ? (
          <div className="space-y-4 pb-10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {/* Filter Tabs: All, Active, Closed */}
              <div className="flex flex-wrap items-center gap-2" role="tablist" aria-label="Filter rooms">
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'all'}
                  onClick={() => setFilter('all')}
                  className={`px-3.5 py-1.5 rounded-full border text-xs font-medium transition-colors ${
                    filter === 'all'
                      ? 'bg-[#0D0D0D] border-[#0D0D0D] text-[#CBCFCD]'
                      : 'bg-transparent border-[#0D0D0D]/30 text-[#0D0D0D]/80 hover:bg-[#0D0D0D]/5'
                  }`}
                >
                  All ({rooms.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'active'}
                  onClick={() => setFilter('active')}
                  className={`px-3.5 py-1.5 rounded-full border text-xs font-medium transition-colors ${
                    filter === 'active'
                      ? 'bg-[#0D0D0D] border-[#0D0D0D] text-[#CBCFCD]'
                      : 'bg-transparent border-[#0D0D0D]/30 text-[#0D0D0D]/80 hover:bg-[#0D0D0D]/5'
                  }`}
                >
                  Active ({activeRooms.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={filter === 'closed'}
                  onClick={() => setFilter('closed')}
                  className={`px-3.5 py-1.5 rounded-full border text-xs font-medium transition-colors ${
                    filter === 'closed'
                      ? 'bg-[#0D0D0D] border-[#0D0D0D] text-[#CBCFCD]'
                      : 'bg-transparent border-[#0D0D0D]/30 text-[#0D0D0D]/80 hover:bg-[#0D0D0D]/5'
                  }`}
                >
                  Closed ({closedRooms.length})
                </button>
              </div>

              {/* Close all active rooms */}
              <button
                type="button"
                disabled={activeRooms.length === 0 || closingBusy}
                onClick={() =>
                  setConfirmAction({
                    type: 'all',
                    count: activeRooms.length,
                    roomIds: activeRooms.map((r) => r.id),
                  })
                }
                className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#F2644E]/45 text-xs font-medium text-[#CBCFCD] transition-colors disabled:opacity-40 disabled:cursor-not-allowed min-h-[34px]"
              >
                <Power className="w-3.5 h-3.5 text-[#F2644E]" />
                <span>Close all active rooms</span>
              </button>
            </div>

            {roomsError && (
              <div className="rounded-2xl glossy-surface border border-[#F2644E]/60 p-4 text-xs text-[#F2644E]">
                {roomsError}
              </div>
            )}

            {roomsLoading ? (
              <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-8 text-center text-sm text-[#CBCFCD]/75">
                Loading rooms...
              </div>
            ) : filteredRooms.length === 0 ? (
              <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-8 text-center text-sm text-[#CBCFCD]/75">
                {filter === 'all'
                  ? 'No rooms recorded yet.'
                  : filter === 'active'
                    ? 'No active rooms right now.'
                    : 'No closed rooms yet.'}
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {filteredRooms.map((room) => (
                  <div
                    key={room.id}
                    className="rounded-2xl glossy-surface border border-[#0D0D0D]/40 hover:border-[#F2644E]/60 p-5 text-[#CBCFCD] transition-all flex flex-col justify-between gap-3"
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedRoomId(room.id)}
                      className="text-left flex flex-col gap-3 w-full"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-tabular text-sm font-bold tracking-wider text-[#CBCFCD]">
                          {room.id}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                            room.isActive
                              ? 'bg-[#0D0D0D] border-[#F2644E]/50 text-[#CBCFCD]'
                              : 'bg-[#0D0D0D]/40 border-[#CBCFCD]/15 text-[#CBCFCD]/65'
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              room.isActive ? 'coral-glow-dot' : 'bg-[#CBCFCD]/40'
                            }`}
                          />
                          {room.isActive ? 'Active' : 'Closed'}
                        </span>
                      </div>

                      <div className="text-xs text-[#CBCFCD]/85 truncate">
                        Host: <span className="font-medium text-[#CBCFCD]">{room.hostName}</span>
                      </div>

                      <div className="pt-2 border-t border-[#CBCFCD]/10 flex items-center justify-between gap-2 text-[11px] text-[#CBCFCD]/65">
                        <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span className="truncate">{formatDateTime(room.createdAt)}</span>
                        </span>
                        <span className="inline-flex items-center gap-1 font-mono-tabular shrink-0 text-[#CBCFCD]/90">
                          <Users className="w-3.5 h-3.5" />
                          {room.participantCount}
                        </span>
                      </div>
                    </button>

                    {room.isActive ? (
                      <button
                        type="button"
                        onClick={() => setConfirmAction({ type: 'single', room })}
                        className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-full bg-[#0D0D0D]/80 hover:bg-[#0D0D0D] border border-[#F2644E]/40 text-xs font-medium text-[#CBCFCD] transition-colors"
                      >
                        <Power className="w-3.5 h-3.5 text-[#F2644E]" />
                        <span>Close room</span>
                      </button>
                    ) : (
                      room.closedAt && (
                        <div className="text-[10px] font-mono-tabular text-[#CBCFCD]/55 truncate">
                          Closed: {formatDateTime(room.closedAt)}
                        </div>
                      )
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <div className="space-y-5 pb-10">
            {detailError && (
              <div className="rounded-2xl glossy-surface border border-[#F2644E]/60 p-4 text-xs text-[#F2644E]">
                {detailError}
              </div>
            )}

            {/* Selected room summary bar */}
            <div className="rounded-2xl glossy-surface border border-[#0D0D0D]/40 p-4 sm:p-5 text-[#CBCFCD] flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                      selectedRoom.isActive
                        ? 'bg-[#0D0D0D] border-[#F2644E]/50 text-[#CBCFCD]'
                        : 'bg-[#0D0D0D]/40 border-[#CBCFCD]/15 text-[#CBCFCD]/65'
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${
                        selectedRoom.isActive ? 'coral-glow-dot' : 'bg-[#CBCFCD]/40'
                      }`}
                    />
                    {selectedRoom.isActive ? 'Active' : 'Closed'}
                  </span>
                  <p className="text-xs text-[#CBCFCD]/65">
                    Created {formatDateTime(selectedRoom.createdAt)}
                  </p>
                </div>
                <p className="mt-1.5 text-sm font-medium text-[#CBCFCD]">
                  Host: {selectedRoom.hostName}
                  {!selectedRoom.isActive && selectedRoom.closedAt
                    ? ` · Closed ${formatDateTime(selectedRoom.closedAt)}`
                    : ''}
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs font-mono-tabular text-[#CBCFCD]/85">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" />
                  {participants.length} participants
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5" />
                  {messages.length} messages
                </span>
                {selectedRoom.isActive && (
                  <button
                    type="button"
                    onClick={() => setConfirmAction({ type: 'single', room: selectedRoom })}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#F2644E]/45 text-xs font-sans font-medium text-[#CBCFCD] transition-colors"
                  >
                    <Power className="w-3.5 h-3.5 text-[#F2644E]" />
                    <span>Close room</span>
                  </button>
                )}
              </div>
            </div>

            {detailLoading ? (
              <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-8 text-center text-sm text-[#CBCFCD]/75">
                Loading room activity...
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                {/* Participants Chronological Log */}
                <section className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-5 text-[#CBCFCD] flex flex-col gap-3">
                  <div className="flex items-center gap-2 pb-2 border-b border-[#CBCFCD]/15">
                    <Users className="w-4 h-4 text-[#F2644E]" />
                    <h2 className="font-display text-xs font-bold uppercase tracking-wider">
                      Participants ({participants.length})
                    </h2>
                  </div>

                  {participants.length === 0 ? (
                    <p className="text-xs font-light text-[#CBCFCD]/60 py-4">
                      No participants recorded for this room.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-[55dvh] overflow-y-auto pr-1">
                      {participants.map((p) => (
                        <div
                          key={p.id}
                          className="rounded-2xl bg-[#0D0D0D]/55 border border-[#CBCFCD]/15 p-3.5 space-y-1.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-sm font-medium text-[#CBCFCD] truncate">
                                {p.name}
                              </span>
                              <span className="px-2 py-0.5 rounded-full bg-[#2A2D2C] border border-[#CBCFCD]/15 text-[10px] uppercase tracking-wider text-[#CBCFCD]/80">
                                {p.role}
                              </span>
                            </div>
                            <span className="text-[11px] text-[#CBCFCD]/70 shrink-0">
                              {p.isOnline ? 'Online' : 'Left'}
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-1 text-[11px] text-[#CBCFCD]/70 font-mono-tabular">
                            <div>Joined: {formatDateTime(p.joinedAt)}</div>
                            <div>
                              Left:{' '}
                              {p.leftAt
                                ? formatDateTime(p.leftAt)
                                : p.isOnline
                                  ? 'Still in room'
                                  : 'Disconnected'}
                            </div>
                          </div>
                          <div className="text-[10px] font-mono-tabular text-[#CBCFCD]/45 truncate">
                            ID: {p.userId}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Full Chat History */}
                <section className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-5 text-[#CBCFCD] flex flex-col gap-3">
                  <div className="flex items-center gap-2 pb-2 border-b border-[#CBCFCD]/15">
                    <MessageSquare className="w-4 h-4 text-[#F2644E]" />
                    <h2 className="font-display text-xs font-bold uppercase tracking-wider">
                      Chat History ({messages.length})
                    </h2>
                  </div>

                  {messages.length === 0 ? (
                    <p className="text-xs font-light text-[#CBCFCD]/60 py-4">
                      No chat messages in this room.
                    </p>
                  ) : (
                    <div className="space-y-2.5 max-h-[55dvh] overflow-y-auto pr-1">
                      {messages.map((m) => (
                        <div
                          key={m.id}
                          className="rounded-2xl bg-[#0D0D0D]/55 border border-[#CBCFCD]/15 p-3.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-medium text-[#CBCFCD]">
                              {m.senderName}
                            </span>
                            <span className="text-[10px] font-mono-tabular text-[#CBCFCD]/55 shrink-0">
                              {formatDateTime(m.createdAt)}
                            </span>
                          </div>
                          <p className="text-xs sm:text-sm font-light text-[#CBCFCD]/90 break-words">
                            {m.text}
                          </p>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </main>

      {/* Confirm Close Room / Close All Modal */}
      {confirmAction && (
        <div
          className="fixed inset-0 z-50 bg-[#0D0D0D]/75 backdrop-blur-sm flex items-center justify-center p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-close-title"
        >
          <div className="w-full max-w-md rounded-3xl glossy-surface border border-[#CBCFCD]/20 p-6 sm:p-7 text-[#CBCFCD] shadow-2xl space-y-4">
            <h2
              id="confirm-close-title"
              className="font-display text-sm sm:text-base font-bold uppercase tracking-wide text-[#CBCFCD]"
            >
              {confirmAction.type === 'single'
                ? `Close Room ${confirmAction.room.id}?`
                : `Close All ${confirmAction.count} Active Rooms?`}
            </h2>
            <p className="text-xs sm:text-sm font-light leading-relaxed text-[#CBCFCD]/80">
              {confirmAction.type === 'single'
                ? `Participants still inside room ${confirmAction.room.id} will see "This room has been closed" and return to the main page, and online participants will be marked as left. Room data and chat history will remain saved.`
                : `All ${confirmAction.count} active rooms will be closed, anyone inside will be disconnected and sent back to the main page, and online participants will be marked as left. Room data and chat history will remain saved.`}
            </p>
            <div className="pt-2 flex items-center justify-end gap-2.5">
              <button
                type="button"
                disabled={closingBusy}
                onClick={() => setConfirmAction(null)}
                className="px-4 py-2.5 rounded-full border border-[#CBCFCD]/25 hover:bg-[#CBCFCD]/10 text-xs font-medium text-[#CBCFCD] transition-colors disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={closingBusy}
                onClick={() => void handleConfirmClose()}
                className="px-5 py-2.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#F2644E]/55 text-xs font-medium text-[#CBCFCD] transition-colors disabled:opacity-50"
              >
                {closingBusy
                  ? 'Closing...'
                  : confirmAction.type === 'single'
                    ? 'Close room'
                    : 'Close all active rooms'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
