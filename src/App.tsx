/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { HomePage } from './components/HomePage';
import { JoinGate } from './components/JoinGate';
import { RoomPage } from './components/RoomPage';

interface ActiveSession {
  roomId: string;
  displayName: string;
  micOn: boolean;
  camOn: boolean;
}

function parseRoomIdFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/room\/([a-zA-Z0-9_-]{3,32})\/?$/);
  return match ? match[1] : null;
}

export default function App() {
  const [routeRoomId, setRouteRoomId] = useState<string | null>(() =>
    parseRoomIdFromPath(window.location.pathname)
  );
  const [session, setSession] = useState<ActiveSession | null>(null);

  useEffect(() => {
    const onPopState = () => {
      const nextRoomId = parseRoomIdFromPath(window.location.pathname);
      setRouteRoomId(nextRoomId);
      if (!nextRoomId) {
        setSession(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const navigateTo = useCallback((path: string) => {
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
    setRouteRoomId(parseRoomIdFromPath(path));
  }, []);

  const handleCreateRoom = useCallback(
    async (displayName: string) => {
      const response = await fetch('/api/rooms', { method: 'POST' });
      if (!response.ok) {
        throw new Error('Failed to create room');
      }
      const data = await response.json();
      const roomId: string = data.roomId;
      setSession({
        roomId,
        displayName,
        micOn: true,
        camOn: false,
      });
      navigateTo(`/room/${roomId}`);
    },
    [navigateTo]
  );

  const handleJoinFromHome = useCallback(
    (roomId: string, displayName: string) => {
      setSession({
        roomId,
        displayName,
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
        micOn: options.micOn,
        camOn: options.camOn,
      });
    },
    [routeRoomId]
  );

  const handleLeaveRoom = useCallback(() => {
    setSession(null);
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
      initialMicOn={session.micOn}
      initialCamOn={session.camOn}
      onLeave={handleLeaveRoom}
    />
  );
}
