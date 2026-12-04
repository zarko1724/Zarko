import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  LogOut,
  MessageSquare,
  Users,
  X,
} from 'lucide-react';
import {
  collection,
  onSnapshot,
  orderBy,
  query,
  Timestamp,
} from 'firebase/firestore';
import { db, formatFirebaseError, logoutOwner } from '../lib/firebase';

interface OwnerDashboardProps {
  isOpen: boolean;
  ownerEmail: string;
  onClose: () => void;
  onLoggedOut: () => void;
}

interface OwnerRoomSummary {
  id: string;
  hostName: string;
  status: 'active' | 'ended';
  createdAt: number | null;
  participantCount: number;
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
  const [roomsLoading, setRoomsLoading] = useState(true);
  const [roomsError, setRoomsError] = useState<string | null>(null);

  const [selectedRoom, setSelectedRoom] = useState<OwnerRoomSummary | null>(null);
  const [participants, setParticipants] = useState<OwnerParticipantRecord[]>([]);
  const [messages, setMessages] = useState<OwnerChatRecord[]>([]);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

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
            const status: 'active' | 'ended' =
              raw.status === 'ended' || raw.active === false ? 'ended' : 'active';
            return {
              id: d.id,
              hostName: typeof raw.hostName === 'string' && raw.hostName ? raw.hostName : 'Host',
              status,
              createdAt: parseMillis(raw.createdAt),
              participantCount:
                typeof raw.participantCount === 'number' && Number.isFinite(raw.participantCount)
                  ? raw.participantCount
                  : 0,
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

  // Real-time participants + messages listeners for selected room (chronological order)
  useEffect(() => {
    if (!isOpen || !selectedRoom) {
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
      collection(db, 'rooms', selectedRoom.id, 'participants'),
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
      collection(db, 'rooms', selectedRoom.id, 'messages'),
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
  }, [isOpen, selectedRoom?.id]);

  if (!isOpen) return null;

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logoutOwner();
      setSelectedRoom(null);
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
              onClick={() => setSelectedRoom(null)}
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
        {!selectedRoom ? (
          <div className="space-y-4 pb-10">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xs sm:text-sm font-bold uppercase tracking-wider text-[#0D0D0D]/80">
                All Rooms ({rooms.length})
              </h2>
              <span className="text-xs font-light text-[#0D0D0D]/60">
                Newest first · Live updates
              </span>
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
            ) : rooms.length === 0 ? (
              <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-8 text-center text-sm text-[#CBCFCD]/75">
                No rooms recorded yet.
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                {rooms.map((room) => (
                  <button
                    key={room.id}
                    type="button"
                    onClick={() => setSelectedRoom(room)}
                    className="text-left rounded-2xl glossy-surface border border-[#0D0D0D]/40 hover:border-[#F2644E]/60 p-5 text-[#CBCFCD] transition-all flex flex-col gap-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono-tabular text-sm font-bold tracking-wider text-[#CBCFCD]">
                        {room.id}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-medium border ${
                          room.status === 'active'
                            ? 'bg-[#0D0D0D] border-[#F2644E]/50 text-[#CBCFCD]'
                            : 'bg-[#0D0D0D]/40 border-[#CBCFCD]/15 text-[#CBCFCD]/65'
                        }`}
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${
                            room.status === 'active' ? 'coral-glow-dot' : 'bg-[#CBCFCD]/40'
                          }`}
                        />
                        {room.status === 'active' ? 'Active' : 'Ended'}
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
                <p className="text-xs text-[#CBCFCD]/65">
                  Created {formatDateTime(selectedRoom.createdAt)}
                </p>
                <p className="mt-0.5 text-sm font-medium text-[#CBCFCD]">
                  Host: {selectedRoom.hostName} · Status: {selectedRoom.status}
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-mono-tabular text-[#CBCFCD]/85">
                <span className="inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5" />
                  {participants.length} participants
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <MessageSquare className="w-3.5 h-3.5" />
                  {messages.length} messages
                </span>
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
    </div>
  );
};
