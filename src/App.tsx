/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { HomePage } from './components/HomePage';
import { JoinGate } from './components/JoinGate';
import { RoomPage } from './components/RoomPage';
import { formatFirebaseError } from './lib/firebase';
import {
  checkRoomExists,
  createFirestoreRoom,
  generateParticipantId,
} from './lib/roomService';

interface ActiveSession {
  roomId: string;
  displayName: string;
  participantId: string;
  micOn: boolean;
  camOn: boolean;
}

function parseRoomIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/room\/([a-zA-Z0-9_-]{3,32})\/?$/);
  if (match) return match[1];
  const params = new URLSearchParams(window.location.search);
  const queryRoom = params.get('room');
  return queryRoom && /^[a-zA-Z0-9_-]{3,32}$/.test(queryRoom) ? queryRoom : null;
}

export default function App() {
  const [routeRoomId, setRouteRoomId] = useState<string | null>(() =>
    parseRoomIdFromPath(window.location.pathname)
  );
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [checkingRoom, setCheckingRoom] = useState(false);
  const [roomCheckError, setRoomCheckError] = useState<string | null>(null);

  useEffect(() => {
    const onPopState = () => {
      const nextRoomId = parseRoomIdFromPath(window.location.pathname);
      setRouteRoomId(nextRoomId);
      setRoomCheckError(null);
      if (!nextRoomId) {
        setSession(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  // Verify room existence in Firestore when a user opens /room/{roomId} directly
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

    checkRoomExists(routeRoomId)
      .then((res) => {
        if (cancelled) return;
        if (!res.exists || !res.active) {
          setRoomCheckError('Room not found');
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
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRouteRoomId(parseRoomIdFromPath(path));
  }, []);

  const handleCreateRoom = useCallback(
    async (displayName: string) => {
      const { roomId, hostId } = await createFirestoreRoom(displayName);
      setRoomCheckError(null);
      setSession({
        roomId,
        displayName,
        participantId: hostId,
        micOn: true,
        camOn: false,
      });
      navigateTo(`/room/${roomId}`);
    },
    [navigateTo]
  );

  const handleJoinFromHome = useCallback(
    async (roomId: string, displayName: string) => {
      const check = await checkRoomExists(roomId);
      if (!check.exists || !check.active) {
        throw new Error('Room not found');
      }
      setRoomCheckError(null);
      setSession({
        roomId,
        displayName,
        participantId: generateParticipantId(),
        micOn: true,
        camOn: false,
      });
      navigateTo(`/room/${roomId}`);
    },
    [navigateTo]
  );

  const handleJoinFromGate = useCallback(
    (options: { displayName: string; micOn: boolean; camOn: boolean }) => {
      if (!routeRoomId) return;
      setSession({
        roomId: routeRoomId,
        displayName: options.displayName,
        participantId: generateParticipantId(),
        micOn: options.micOn,
        camOn: options.camOn,
      });
    },
    [routeRoomId]
  );

  const handleLeaveRoom = useCallback(() => {
    setSession(null);
    setRoomCheckError(null);
    navigateTo('/');
  }, [navigateTo]);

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
                {roomCheckError === 'Room not found' ? 'ROOM NOT FOUND' : 'UNABLE TO JOIN'}
              </h1>
              <p className="mt-3 text-sm font-light text-[#CBCFCD]/80">
                {roomCheckError === 'Room not found'
                  ? `Room "${routeRoomId}" does not exist or has ended.`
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
      initialMicOn={session.micOn}
      initialCamOn={session.camOn}
      onLeave={handleLeaveRoom}
    />
  );
}
