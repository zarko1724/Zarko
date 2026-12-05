/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { HomePage } from './components/HomePage';
import { JoinGate } from './components/JoinGate';
import { OfflineScreen } from './components/OfflineScreen';
import { RoomPage } from './components/RoomPage';
import { useOnlineStatus } from './hooks/useOnlineStatus';
import { ensureSignedIn, formatFirebaseError } from './lib/firebase';
import {
  checkRoomExists,
  createFirestoreRoom,
  generateParticipantId,
} from './lib/roomService';

interface ActiveSession {
  roomId: string;
  displayName: string;
  participantId: string;
  isCreator: boolean;
}

function parseRoomIdFromUrl(urlInput: string): string | null {
  try {
    const origin =
      typeof window !== 'undefined' ? window.location.origin : 'https://example.com';
    const url = new URL(urlInput, origin);
    const match = url.pathname.match(/^\/room\/([a-zA-Z0-9_-]{3,32})\/?$/);
    if (match) return match[1];
    const queryRoom = url.searchParams.get('room');
    return queryRoom && /^[a-zA-Z0-9_-]{3,32}$/.test(queryRoom) ? queryRoom : null;
  } catch {
    return null;
  }
}

export default function App() {
  const isOnline = useOnlineStatus();
  const [routeRoomId, setRouteRoomId] = useState<string | null>(() =>
    parseRoomIdFromUrl(`${window.location.pathname}${window.location.search}`)
  );
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [checkingRoom, setCheckingRoom] = useState(false);
  const [roomCheckError, setRoomCheckError] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      const nextRoomId = parseRoomIdFromUrl(
        `${window.location.pathname}${window.location.search}`
      );
      setRouteRoomId(nextRoomId);
      setRoomCheckError(null);
      if (!nextRoomId) {
        setSession(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Verify room existence and capacity in Firestore when opening an invite link (/room/{id} or ?room={id})
  useEffect(() => {
    if (!routeRoomId) {
      setCheckingRoom(false);
      setRoomCheckError(null);
      return;
    }

    if (session && session.roomId === routeRoomId) {
      setCheckingRoom(false);
      setRoomCheckError(null);
      return;
    }

    let cancelled = false;
    setCheckingRoom(true);
    setRoomCheckError(null);

    ensureSignedIn()
      .then((user) => {
        const persistentClientId = user?.uid || generateParticipantId();
        return checkRoomExists(routeRoomId, persistentClientId);
      })
      .then((res) => {
        if (cancelled) return;
        if (!res.exists) {
          setRoomCheckError('Room not found');
        } else if (res.closed || !res.active) {
          setRoomCheckError('This room has been closed');
        } else if (res.isFull) {
          setRoomCheckError('Room is full');
        }
        setCheckingRoom(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setRoomCheckError(formatFirebaseError(err, 'Unable to verify room.'));
        setCheckingRoom(false);
      });

    return () => {
      cancelled = true;
    };
  }, [routeRoomId, session]);

  const navigateTo = useCallback((path: string) => {
    const current = `${window.location.pathname}${window.location.search}`;
    if (current !== path) {
      window.history.pushState({}, '', path);
    }
    setRouteRoomId(parseRoomIdFromUrl(path));
  }, []);

  const handleCreateRoom = useCallback(
    async (displayName: string) => {
      const { roomId, hostId } = await createFirestoreRoom(displayName);
      setRoomCheckError(null);
      setSession({
        roomId,
        displayName,
        participantId: hostId,
        isCreator: true,
      });
      navigateTo(`/?room=${encodeURIComponent(roomId)}`);
    },
    [navigateTo]
  );

  const handleJoinFromHome = useCallback(
    async (roomId: string, displayName: string) => {
      const user = await ensureSignedIn();
      const clientId = user?.uid || generateParticipantId();
      const check = await checkRoomExists(roomId, clientId);
      if (!check.exists) {
        throw new Error('Room not found');
      }
      if (check.closed || !check.active) {
        throw new Error('This room has been closed');
      }
      if (check.isFull) {
        throw new Error('Room is full');
      }
      setRoomCheckError(null);
      setSession({
        roomId,
        displayName,
        participantId: clientId,
        isCreator: false,
      });
      navigateTo(`/?room=${encodeURIComponent(roomId)}`);
    },
    [navigateTo]
  );

  const handleJoinFromGate = useCallback(
    async (options: { displayName: string }) => {
      if (!routeRoomId) return;
      const user = await ensureSignedIn();
      if (!user) {
        throw new Error('Could not join room. Please enable Anonymous auth and try again.');
      }
      const check = await checkRoomExists(routeRoomId, user.uid);
      if (!check.exists) {
        throw new Error('Room not found');
      }
      if (check.closed || !check.active) {
        throw new Error('This room has been closed');
      }
      if (check.isFull) {
        throw new Error('Room is full');
      }
      setSession({
        roomId: routeRoomId,
        displayName: options.displayName,
        participantId: user.uid,
        isCreator: false,
      });
    },
    [routeRoomId]
  );

  const handleLeaveRoom = useCallback(() => {
    setSession(null);
    setRoomCheckError(null);
    navigateTo('/');
  }, [navigateTo]);

  if (!isOnline && !session) {
    return <OfflineScreen />;
  }

  if (!routeRoomId) {
    return (
      <HomePage
        onCreateRoom={handleCreateRoom}
        onJoinRoom={handleJoinFromHome}
      />
    );
  }

  if (!session || session.roomId !== routeRoomId) {
    if (checkingRoom) {
      return (
        <div className="min-h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col items-center justify-center p-6">
          <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 px-8 py-6 text-center text-[#CBCFCD]">
            <p className="font-display text-sm font-bold uppercase tracking-wider">
              CHECKING ROOM
            </p>
            <p className="mt-2 text-xs font-light text-[#CBCFCD]/75">
              Connecting to Zarko Studio...
            </p>
          </div>
        </div>
      );
    }

    if (roomCheckError) {
      return (
        <div className="min-h-dvh w-full matte-canvas text-[#0D0D0D] flex flex-col justify-between px-5 py-6 sm:px-10 sm:py-8">
          <header className="w-full max-w-4xl mx-auto flex items-center justify-between">
            <button
              type="button"
              onClick={handleLeaveRoom}
              className="font-display text-xs sm:text-sm font-bold uppercase tracking-[0.14em] text-[#0D0D0D] hover:opacity-75 transition-opacity"
            >
              ZARKO STUDIO
            </button>
            <span className="font-hindi text-xs text-[#0D0D0D]/65">ज़ारको स्टूडियो</span>
          </header>

          <main className="w-full max-w-md mx-auto my-auto text-center">
            <div className="rounded-3xl glossy-surface border border-[#0D0D0D]/40 p-7 sm:p-8 text-[#CBCFCD]">
              <h1 className="font-display text-xl sm:text-2xl font-extrabold uppercase tracking-tight text-[#CBCFCD]">
                {roomCheckError === 'Room not found'
                  ? 'ROOM NOT FOUND'
                  : roomCheckError === 'This room has been closed'
                    ? 'ROOM CLOSED'
                    : roomCheckError === 'Room has ended'
                      ? 'ROOM ENDED'
                      : roomCheckError === 'Room is full'
                        ? 'ROOM IS FULL'
                        : 'UNABLE TO JOIN'}
              </h1>
              <p className="mt-3 text-sm font-light text-[#CBCFCD]/80">
                {roomCheckError === 'Room not found'
                  ? `Room "${routeRoomId}" does not exist.`
                  : roomCheckError === 'This room has been closed'
                    ? 'This room has been closed'
                    : roomCheckError === 'Room has ended'
                      ? `Room "${routeRoomId}" has ended.`
                      : roomCheckError === 'Room is full'
                        ? 'Room is full. Please ask the host or try another room.'
                        : roomCheckError}
              </p>
              <div className="mt-6 flex flex-col items-center">
                <button
                  type="button"
                  onClick={handleLeaveRoom}
                  className="px-7 py-3.5 rounded-full bg-[#0D0D0D] hover:bg-[#0D0D0D]/85 border border-[#CBCFCD]/20 text-xs font-medium text-[#CBCFCD] transition-colors min-h-[44px]"
                >
                  Back to Home
                </button>
                <span className="mt-2 h-[2px] w-16 rounded-full coral-glow-strip" aria-hidden="true" />
              </div>
            </div>
          </main>

          <footer className="text-center font-hindi text-xs text-[#0D0D0D]/55">
            ज़ारको स्टूडियो
          </footer>
        </div>
      );
    }

    return (
      <JoinGate
        roomId={routeRoomId}
        onJoin={handleJoinFromGate}
        onBackHome={handleLeaveRoom}
      />
    );
  }

  return (
    <RoomPage
      roomId={session.roomId}
      displayName={session.displayName}
      participantId={session.participantId}
      isCreator={session.isCreator}
      onLeave={handleLeaveRoom}
    />
  );
}
