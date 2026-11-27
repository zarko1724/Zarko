import 'dotenv/config';
import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { Server } from 'socket.io';
import { RoomManager, isValidRoomId } from './server/roomManager.ts';
import type { MediaSource, PlaybackUpdatePayload, WebRTCSignalPayload } from './shared/types.ts';

const PORT = Number(process.env.PORT) || 3000;
const IS_PRODUCTION = process.env.NODE_ENV === 'production';

async function startServer() {
  const app = express();
  const httpServer = http.createServer(app);

  app.use(express.json({ limit: '64kb' }));

  const roomManager = new RoomManager();

  // Socket.IO signaling and real-time watch-party sync
  const io = new Server(httpServer, {
    cors: {
      origin: true,
      methods: ['GET', 'POST'],
      credentials: true,
    },
    pingInterval: 10000,
    pingTimeout: 20000,
  });

  // REST endpoint: Create a new room and return its unique ID
  app.post('/api/rooms', (_req, res) => {
    const room = roomManager.createRoom();
    res.json({ roomId: room.roomId });
  });

  // REST endpoint: Check if a room ID is valid and get basic occupancy info
  app.get('/api/rooms/:roomId', (req, res) => {
    const { roomId } = req.params;
    if (!isValidRoomId(roomId)) {
      res.status(400).json({ error: 'Invalid room code format.' });
      return;
    }
    const room = roomManager.getRoom(roomId);
    res.json({
      roomId,
      exists: Boolean(room),
      participantCount: room ? room.participants.size : 0,
    });
  });

  // REST endpoint: Provide ICE servers (STUN + optional TURN from server env)
  app.get('/api/ice-servers', (_req, res) => {
    const iceServers: RTCIceServer[] = [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' },
      { urls: 'stun:stun2.l.google.com:19302' },
    ];

    const turnUrl = process.env.TURN_SERVER_URL?.trim();
    const turnUsername = process.env.TURN_USERNAME?.trim();
    const turnCredential = process.env.TURN_CREDENTIAL?.trim();

    if (turnUrl) {
      iceServers.push({
        urls: turnUrl.split(',').map((u) => u.trim()).filter(Boolean),
        ...(turnUsername ? { username: turnUsername } : {}),
        ...(turnCredential ? { credential: turnCredential } : {}),
      });
    }

    res.json({
      iceServers,
      turnConfigured: Boolean(turnUrl),
    });
  });

  // Socket.IO connection lifecycle
  io.on('connection', (socket) => {
    let activeRoomId: string | null = null;

    socket.on(
      'room:join',
      (
        payload: { roomId?: string; displayName?: string; micOn?: boolean; camOn?: boolean },
        ack?: (response: { ok: boolean; error?: string; state?: ReturnType<RoomManager['serializeRoom']> }) => void
      ) => {
        const roomId = payload?.roomId?.trim();
        if (!isValidRoomId(roomId)) {
          ack?.({ ok: false, error: 'Invalid room ID.' });
          return;
        }

        // Leave any prior room first
        if (activeRoomId && activeRoomId !== roomId) {
          socket.leave(activeRoomId);
          const left = roomManager.leaveRoom(activeRoomId, socket.id);
          if (left.room) {
            io.to(activeRoomId).emit('room:state', roomManager.serializeRoom(left.room));
          }
        }

        activeRoomId = roomId;
        socket.join(roomId);

        const { room, participant } = roomManager.joinRoom(
          roomId,
          socket.id,
          payload?.displayName || 'Guest',
          { micOn: payload?.micOn, camOn: payload?.camOn }
        );

        const serialized = roomManager.serializeRoom(room);
        ack?.({ ok: true, state: serialized });

        // Notify everyone else in the room about the updated state & new peer
        socket.to(roomId).emit('room:participant-joined', { participant });
        io.to(roomId).emit('room:state', serialized);
      }
    );

    socket.on('room:request-state', () => {
      if (!activeRoomId) return;
      const room = roomManager.getRoom(activeRoomId);
      if (!room) return;
      socket.emit('room:state', roomManager.serializeRoom(room));
    });

    socket.on('room:toggle-guest-control', (payload: { allow?: boolean }) => {
      if (!activeRoomId) return;
      const room = roomManager.setGuestsCanControl(activeRoomId, socket.id, Boolean(payload?.allow));
      if (!room) return;
      io.to(activeRoomId).emit('room:state', roomManager.serializeRoom(room));
    });

    socket.on('media:set-source', (payload: MediaSource) => {
      if (!activeRoomId) return;
      const result = roomManager.setMediaSource(activeRoomId, socket.id, payload);
      if (!result) return;
      io.to(activeRoomId).emit('room:state', roomManager.serializeRoom(result.room));
    });

    socket.on('playback:update', (payload: PlaybackUpdatePayload) => {
      if (!activeRoomId) return;
      const updated = roomManager.updatePlayback(activeRoomId, socket.id, payload);
      if (!updated) return;
      io.to(activeRoomId).emit('playback:sync', {
        playback: updated,
        senderId: socket.id,
        serverTime: Date.now(),
      });
    });

    // Periodic drift heartbeat sent by current host
    socket.on('playback:heartbeat', (payload: { position: number; isPlaying: boolean; playbackRate: number }) => {
      if (!activeRoomId) return;
      const room = roomManager.getRoom(activeRoomId);
      if (!room || room.hostId !== socket.id) return;
      const updated = roomManager.updatePlayback(activeRoomId, socket.id, payload);
      if (!updated) return;
      socket.to(activeRoomId).emit('playback:heartbeat', {
        playback: updated,
        serverTime: Date.now(),
      });
    });

    socket.on(
      'participant:media-state',
      (payload: {
        micOn?: boolean;
        camOn?: boolean;
        camStreamId?: string | null;
        cinemaStreamId?: string | null;
      }) => {
        if (!activeRoomId) return;
        const updated = roomManager.updateParticipantMedia(activeRoomId, socket.id, payload);
        if (!updated) return;
        const room = roomManager.getRoom(activeRoomId);
        if (!room) return;
        io.to(activeRoomId).emit('room:state', roomManager.serializeRoom(room));
      }
    );

    socket.on('chat:send', (payload: { text?: string }) => {
      if (!activeRoomId) return;
      const message = roomManager.addChatMessage(activeRoomId, socket.id, payload?.text);
      if (!message) return;
      io.to(activeRoomId).emit('chat:message', message);
    });

    // WebRTC peer-to-peer signaling relay
    socket.on('webrtc:offer', (payload: WebRTCSignalPayload) => {
      if (!activeRoomId || !payload?.targetId || !payload?.description) return;
      const room = roomManager.getRoom(activeRoomId);
      if (!room || !room.participants.has(payload.targetId)) return;
      io.to(payload.targetId).emit('webrtc:offer', {
        fromId: socket.id,
        description: payload.description,
      });
    });

    socket.on('webrtc:answer', (payload: WebRTCSignalPayload) => {
      if (!activeRoomId || !payload?.targetId || !payload?.description) return;
      const room = roomManager.getRoom(activeRoomId);
      if (!room || !room.participants.has(payload.targetId)) return;
      io.to(payload.targetId).emit('webrtc:answer', {
        fromId: socket.id,
        description: payload.description,
      });
    });

    socket.on('webrtc:ice-candidate', (payload: WebRTCSignalPayload) => {
      if (!activeRoomId || !payload?.targetId || !payload?.candidate) return;
      const room = roomManager.getRoom(activeRoomId);
      if (!room || !room.participants.has(payload.targetId)) return;
      io.to(payload.targetId).emit('webrtc:ice-candidate', {
        fromId: socket.id,
        candidate: payload.candidate,
      });
    });

    const handleDisconnect = () => {
      if (!activeRoomId) return;
      const leavingRoomId = activeRoomId;
      activeRoomId = null;
      socket.leave(leavingRoomId);
      const { room } = roomManager.leaveRoom(leavingRoomId, socket.id);
      io.to(leavingRoomId).emit('room:participant-left', { participantId: socket.id });
      if (room) {
        io.to(leavingRoomId).emit('room:state', roomManager.serializeRoom(room));
      }
    };

    socket.on('room:leave', handleDisconnect);
    socket.on('disconnect', handleDisconnect);
  });

  // Frontend serving: Vite middleware in development, dist/ in production
  if (!IS_PRODUCTION && fs.existsSync(path.resolve(process.cwd(), 'vite.config.ts'))) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Zarko Studio server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Zarko Studio server:', err);
  process.exit(1);
});
