import { useCallback, useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import type {
  ChatMessage,
  MediaSource,
  Participant,
  PlaybackState,
  PlaybackUpdatePayload,
  QualityPreset,
  RoomState,
} from '../../shared/types';
import {
  applyCinemaSenderQuality,
  DEFAULT_ICE_SERVERS,
  fetchIceServers,
  getDisplayMediaConstraints,
} from '../lib/webrtcConfig';

interface PeerEntry {
  pc: RTCPeerConnection;
  makingOffer: boolean;
  ignoreOffer: boolean;
  isSettingRemoteAnswerPending: boolean;
  polite: boolean;
  camSenders: RTCRtpSender[];
  cinemaSenders: RTCRtpSender[];
  rawStreams: Map<string, MediaStream>;
}

interface UseWatchPartyOptions {
  roomId: string;
  displayName: string;
  initialMicOn?: boolean;
  initialCamOn?: boolean;
  isChatOpen: boolean;
}

export function useWatchParty({
  roomId,
  displayName,
  initialMicOn = true,
  initialCamOn = false,
  isChatOpen,
}: UseWatchPartyOptions) {
  const [socketId, setSocketId] = useState<string | null>(null);
  const [connected, setConnected] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [roomState, setRoomState] = useState<RoomState | null>(null);
  const [clockOffsetMs, setClockOffsetMs] = useState(0);
  const [unreadCount, setUnreadCount] = useState(0);

  const [micOn, setMicOn] = useState(initialMicOn);
  const [camOn, setCamOn] = useState(initialCamOn);
  const [quality, setQualityState] = useState<QualityPreset>('auto');
  const [turnConfigured, setTurnConfigured] = useState(false);
  const [mediaNotice, setMediaNotice] = useState<string | null>(null);

  const [localCamStream, setLocalCamStream] = useState<MediaStream | null>(null);
  const [localCinemaStream, setLocalCinemaStream] = useState<MediaStream | null>(null);
  const [remoteCamStreams, setRemoteCamStreams] = useState<Record<string, MediaStream>>({});
  const [remoteCinemaStream, setRemoteCinemaStream] = useState<MediaStream | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const peersRef = useRef<Map<string, PeerEntry>>(new Map());
  const iceServersRef = useRef<RTCIceServer[]>(DEFAULT_ICE_SERVERS);
  const localCamStreamRef = useRef<MediaStream | null>(null);
  const localCinemaStreamRef = useRef<MediaStream | null>(null);
  const roomStateRef = useRef<RoomState | null>(null);
  const qualityRef = useRef<QualityPreset>('auto');
  const isChatOpenRef = useRef(isChatOpen);
  const autoBitrateRef = useRef<{ maxBitrateBps: number; scaleDownBy: number }>({
    maxBitrateBps: 6_000_000,
    scaleDownBy: 1,
  });
  const prevPacketsLostRef = useRef<Map<string, { lost: number; sent: number }>>(new Map());

  isChatOpenRef.current = isChatOpen;
  qualityRef.current = quality;

  useEffect(() => {
    if (isChatOpen) {
      setUnreadCount(0);
    }
  }, [isChatOpen]);

  // Keep refs synchronized with state
  const updateLocalCamStream = useCallback((stream: MediaStream | null) => {
    localCamStreamRef.current = stream;
    setLocalCamStream(stream);
  }, []);

  const updateLocalCinemaStream = useCallback((stream: MediaStream | null) => {
    localCinemaStreamRef.current = stream;
    setLocalCinemaStream(stream);
  }, []);

  // Reclassify received MediaStreams into camera/voice streams vs shared cinema stream
  const reclassifyRemoteStreams = useCallback((latestRoomState: RoomState | null) => {
    if (!latestRoomState) return;
    const nextCamStreams: Record<string, MediaStream> = {};
    let nextCinema: MediaStream | null = null;
    const presenterId = latestRoomState.mediaSource.presenterId;

    for (const participant of latestRoomState.participants) {
      if (participant.id === socketRef.current?.id) continue;
      const peer = peersRef.current.get(participant.id);
      if (!peer) continue;

      for (const [streamId, stream] of peer.rawStreams.entries()) {
        if (participant.cinemaStreamId && streamId === participant.cinemaStreamId) {
          if (participant.id === presenterId) {
            nextCinema = stream;
          }
        } else if (participant.camStreamId && streamId === participant.camStreamId) {
          nextCamStreams[participant.id] = stream;
        } else if (!participant.cinemaStreamId && stream.getTracks().length > 0) {
          // Fallback before stream-meta arrives: assign non-cinema stream as cam/voice
          nextCamStreams[participant.id] = stream;
        }
      }
    }

    setRemoteCamStreams(nextCamStreams);
    setRemoteCinemaStream(nextCinema);
  }, []);

  // Attach local tracks to a specific PeerConnection cleanly
  const syncLocalTracksToPeer = useCallback((peerId: string, peer: PeerEntry) => {
    const camStream = localCamStreamRef.current;
    const cinemaStream = localCinemaStreamRef.current;

    // Sync cam/mic tracks
    const desiredCamTracks = camStream ? camStream.getTracks() : [];
    for (const sender of [...peer.camSenders]) {
      if (!sender.track || !desiredCamTracks.includes(sender.track)) {
        try {
          peer.pc.removeTrack(sender);
        } catch {
          // ignore if closed
        }
        peer.camSenders = peer.camSenders.filter((s) => s !== sender);
      }
    }
    if (camStream) {
      for (const track of desiredCamTracks) {
        const alreadyAdded = peer.camSenders.some((s) => s.track === track);
        if (!alreadyAdded) {
          const sender = peer.pc.addTrack(track, camStream);
          peer.camSenders.push(sender);
        }
      }
    }

    // Sync cinema (screen share or file) tracks
    const desiredCinemaTracks = cinemaStream ? cinemaStream.getTracks() : [];
    for (const sender of [...peer.cinemaSenders]) {
      if (!sender.track || !desiredCinemaTracks.includes(sender.track)) {
        try {
          peer.pc.removeTrack(sender);
        } catch {
          // ignore if closed
        }
        peer.cinemaSenders = peer.cinemaSenders.filter((s) => s !== sender);
      }
    }
    if (cinemaStream) {
      for (const track of desiredCinemaTracks) {
        const alreadyAdded = peer.cinemaSenders.some((s) => s.track === track);
        if (!alreadyAdded) {
          const sender = peer.pc.addTrack(track, cinemaStream);
          peer.cinemaSenders.push(sender);
          if (track.kind === 'video') {
            applyCinemaSenderQuality(
              sender,
              qualityRef.current,
              qualityRef.current === 'auto' ? autoBitrateRef.current : undefined
            );
          }
        }
      }
    }
  }, []);

  const syncAllPeersTracks = useCallback(() => {
    for (const [peerId, peer] of peersRef.current.entries()) {
      syncLocalTracksToPeer(peerId, peer);
    }
  }, [syncLocalTracksToPeer]);

  const createPeerConnection = useCallback(
    (peerId: string): PeerEntry => {
      const existing = peersRef.current.get(peerId);
      if (existing) return existing;

      const socket = socketRef.current;
      const myId = socket?.id || '';
      const polite = myId.localeCompare(peerId) < 0;

      const pc = new RTCPeerConnection({
        iceServers: iceServersRef.current,
        iceCandidatePoolSize: 4,
      });

      const entry: PeerEntry = {
        pc,
        makingOffer: false,
        ignoreOffer: false,
        isSettingRemoteAnswerPending: false,
        polite,
        camSenders: [],
        cinemaSenders: [],
        rawStreams: new Map(),
      };

      peersRef.current.set(peerId, entry);

      pc.onicecandidate = (event) => {
        if (event.candidate && socketRef.current) {
          socketRef.current.emit('webrtc:ice-candidate', {
            targetId: peerId,
            candidate: event.candidate.toJSON(),
          });
        }
      };

      pc.onnegotiationneeded = async () => {
        try {
          entry.makingOffer = true;
          await pc.setLocalDescription();
          if (pc.localDescription && socketRef.current) {
            socketRef.current.emit('webrtc:offer', {
              targetId: peerId,
              description: pc.localDescription.toJSON(),
            });
          }
        } catch {
          // Negotiation errors are handled by perfect negotiation rollback
        } finally {
          entry.makingOffer = false;
        }
      };

      pc.ontrack = (event) => {
        const stream = event.streams[0] || new MediaStream([event.track]);
        entry.rawStreams.set(stream.id, stream);

        event.track.onended = () => {
          const remainingLive = stream.getTracks().some((t) => t.readyState === 'live');
          if (!remainingLive) {
            entry.rawStreams.delete(stream.id);
          }
          reclassifyRemoteStreams(roomStateRef.current);
        };

        stream.onremovetrack = () => {
          if (stream.getTracks().length === 0) {
            entry.rawStreams.delete(stream.id);
          }
          reclassifyRemoteStreams(roomStateRef.current);
        };

        reclassifyRemoteStreams(roomStateRef.current);
      };

      pc.oniceconnectionstatechange = () => {
        if (pc.iceConnectionState === 'failed') {
          pc.restartIce?.();
        }
      };

      syncLocalTracksToPeer(peerId, entry);
      return entry;
    },
    [reclassifyRemoteStreams, syncLocalTracksToPeer]
  );

  const closePeerConnection = useCallback(
    (peerId: string) => {
      const entry = peersRef.current.get(peerId);
      if (!entry) return;
      try {
        entry.pc.close();
      } catch {
        // ignore
      }
      peersRef.current.delete(peerId);
      reclassifyRemoteStreams(roomStateRef.current);
    },
    [reclassifyRemoteStreams]
  );

  // Initialize local mic/camera & Socket.IO connection
  useEffect(() => {
    let cancelled = false;

    const init = async () => {
      const iceResult = await fetchIceServers();
      if (cancelled) return;
      iceServersRef.current = iceResult.iceServers;
      setTurnConfigured(iceResult.turnConfigured);

      // Acquire initial local mic/cam if requested
      let stream: MediaStream | null = null;
      if (initialMicOn || initialCamOn) {
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            audio: initialMicOn
              ? {
                  echoCancellation: true,
                  noiseSuppression: true,
                  autoGainControl: true,
                }
              : false,
            video: initialCamOn
              ? {
                  width: { ideal: 640 },
                  height: { ideal: 360 },
                  frameRate: { ideal: 30 },
                }
              : false,
          });
        } catch {
          // Fallback: try audio-only if camera failed
          if (initialMicOn) {
            try {
              stream = await navigator.mediaDevices.getUserMedia({
                audio: {
                  echoCancellation: true,
                  noiseSuppression: true,
                  autoGainControl: true,
                },
                video: false,
              });
              setCamOn(false);
            } catch {
              setMicOn(false);
              setCamOn(false);
              setMediaNotice('Microphone or camera access was denied; you can still watch and chat.');
            }
          } else {
            setCamOn(false);
          }
        }
      }

      if (cancelled) {
        stream?.getTracks().forEach((t) => t.stop());
        return;
      }

      if (stream) {
        updateLocalCamStream(stream);
      }

      const socket = io({
        transports: ['websocket', 'polling'],
        reconnection: true,
        reconnectionAttempts: Infinity,
        reconnectionDelay: 1000,
      });
      socketRef.current = socket;

      const joinCurrentRoom = () => {
        const currentCam = localCamStreamRef.current;
        const hasLiveAudio = Boolean(currentCam?.getAudioTracks().some((t) => t.enabled));
        const hasLiveVideo = Boolean(currentCam?.getVideoTracks().some((t) => t.enabled));

        socket.emit(
          'room:join',
          {
            roomId,
            displayName,
            micOn: hasLiveAudio,
            camOn: hasLiveVideo,
          },
          (ack: { ok: boolean; error?: string; state?: RoomState }) => {
            if (!ack?.ok || !ack.state) {
              setJoinError(ack?.error || 'Could not join room.');
              return;
            }
            setJoinError(null);
            roomStateRef.current = ack.state;
            setRoomState(ack.state);
            setClockOffsetMs(ack.state.serverTime - Date.now());

            // Announce our stream IDs if we already acquired local streams
            socket.emit('participant:media-state', {
              micOn: hasLiveAudio,
              camOn: hasLiveVideo,
              camStreamId: currentCam?.id || null,
              cinemaStreamId: localCinemaStreamRef.current?.id || null,
            });

            // Establish WebRTC peer connections with all existing participants
            for (const p of ack.state.participants) {
              if (p.id !== socket.id) {
                createPeerConnection(p.id);
              }
            }
            reclassifyRemoteStreams(ack.state);
          }
        );
      };

      socket.on('connect', () => {
        setConnected(true);
        setSocketId(socket.id || null);
        joinCurrentRoom();
      });

      socket.on('disconnect', () => {
        setConnected(false);
      });

      socket.on('room:state', (nextState: RoomState) => {
        roomStateRef.current = nextState;
        setRoomState(nextState);
        setClockOffsetMs(nextState.serverTime - Date.now());

        const activeIds = new Set(nextState.participants.map((p) => p.id));
        for (const p of nextState.participants) {
          if (p.id !== socket.id && !peersRef.current.has(p.id)) {
            createPeerConnection(p.id);
          }
        }
        for (const existingPeerId of Array.from(peersRef.current.keys())) {
          if (!activeIds.has(existingPeerId)) {
            closePeerConnection(existingPeerId);
          }
        }
        reclassifyRemoteStreams(nextState);
      });

      socket.on('room:participant-left', ({ participantId }: { participantId: string }) => {
        closePeerConnection(participantId);
      });

      socket.on(
        'playback:sync',
        ({
          playback,
          serverTime,
        }: {
          playback: PlaybackState;
          senderId: string;
          serverTime: number;
        }) => {
          setClockOffsetMs(serverTime - Date.now());
          setRoomState((prev) => {
            if (!prev) return prev;
            const updated = { ...prev, playback, serverTime };
            roomStateRef.current = updated;
            return updated;
          });
        }
      );

      socket.on(
        'playback:heartbeat',
        ({ playback, serverTime }: { playback: PlaybackState; serverTime: number }) => {
          setClockOffsetMs(serverTime - Date.now());
          setRoomState((prev) => {
            if (!prev) return prev;
            const updated = { ...prev, playback, serverTime };
            roomStateRef.current = updated;
            return updated;
          });
        }
      );

      socket.on('chat:message', (msg: ChatMessage) => {
        setRoomState((prev) => {
          if (!prev) return prev;
          if (prev.messages.some((m) => m.id === msg.id)) return prev;
          const updated = { ...prev, messages: [...prev.messages, msg] };
          roomStateRef.current = updated;
          return updated;
        });
        if (!isChatOpenRef.current && msg.senderId !== socket.id) {
          setUnreadCount((c) => c + 1);
        }
      });

      // Perfect Negotiation signal handlers
      socket.on(
        'webrtc:offer',
        async ({
          fromId,
          description,
        }: {
          fromId: string;
          description: RTCSessionDescriptionInit;
        }) => {
          const peer = createPeerConnection(fromId);
          try {
            const readyForOffer =
              !peer.makingOffer &&
              (peer.pc.signalingState === 'stable' || peer.isSettingRemoteAnswerPending);
            const offerCollision = description.type === 'offer' && !readyForOffer;
            peer.ignoreOffer = !peer.polite && offerCollision;
            if (peer.ignoreOffer) return;

            peer.isSettingRemoteAnswerPending = description.type === 'answer';
            await peer.pc.setRemoteDescription(description);
            peer.isSettingRemoteAnswerPending = false;

            if (description.type === 'offer') {
              await peer.pc.setLocalDescription();
              if (peer.pc.localDescription) {
                socket.emit('webrtc:answer', {
                  targetId: fromId,
                  description: peer.pc.localDescription.toJSON(),
                });
              }
            }
          } catch {
            peer.isSettingRemoteAnswerPending = false;
          }
        }
      );

      socket.on(
        'webrtc:answer',
        async ({
          fromId,
          description,
        }: {
          fromId: string;
          description: RTCSessionDescriptionInit;
        }) => {
          const peer = peersRef.current.get(fromId);
          if (!peer) return;
          try {
            peer.isSettingRemoteAnswerPending = true;
            await peer.pc.setRemoteDescription(description);
            peer.isSettingRemoteAnswerPending = false;
          } catch {
            peer.isSettingRemoteAnswerPending = false;
          }
        }
      );

      socket.on(
        'webrtc:ice-candidate',
        async ({
          fromId,
          candidate,
        }: {
          fromId: string;
          candidate: RTCIceCandidateInit;
        }) => {
          const peer = peersRef.current.get(fromId);
          if (!peer) return;
          try {
            await peer.pc.addIceCandidate(candidate);
          } catch {
            // Ignore stale ICE candidates during rollback
          }
        }
      );
    };

    init();

    return () => {
      cancelled = true;
      if (socketRef.current) {
        socketRef.current.emit('room:leave');
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      for (const peerId of Array.from(peersRef.current.keys())) {
        closePeerConnection(peerId);
      }
      localCamStreamRef.current?.getTracks().forEach((t) => t.stop());
      localCinemaStreamRef.current?.getTracks().forEach((t) => t.stop());
      localCamStreamRef.current = null;
      localCinemaStreamRef.current = null;
    };
  }, [
    roomId,
    displayName,
    initialMicOn,
    initialCamOn,
    createPeerConnection,
    closePeerConnection,
    reclassifyRemoteStreams,
    updateLocalCamStream,
  ]);

  // Adaptive quality monitor when quality === 'auto' and presenting cinema stream
  useEffect(() => {
    if (quality !== 'auto' || !localCinemaStream) return;

    const timer = setInterval(async () => {
      let worstLossRatio = 0;
      let maxRtt = 0;

      for (const [peerId, peer] of peersRef.current.entries()) {
        for (const sender of peer.cinemaSenders) {
          if (!sender.track || sender.track.kind !== 'video') continue;
          try {
            const stats = await sender.getStats();
            stats.forEach((report) => {
              if (report.type === 'outbound-rtp' && report.kind === 'video') {
                const sent = Number(report.packetsSent || 0);
                const prev = prevPacketsLostRef.current.get(peerId) || { lost: 0, sent: 0 };
                prevPacketsLostRef.current.set(peerId, { lost: prev.lost, sent });
              }
              if (report.type === 'remote-inbound-rtp' && report.kind === 'video') {
                const totalLost = Number(report.packetsLost || 0);
                const rtt = Number(report.roundTripTime || 0);
                if (rtt > maxRtt) maxRtt = rtt;
                const prev = prevPacketsLostRef.current.get(peerId);
                if (prev && prev.sent > 0) {
                  const deltaLost = Math.max(0, totalLost - prev.lost);
                  const lossRatio = deltaLost / Math.max(1, prev.sent);
                  if (lossRatio > worstLossRatio) worstLossRatio = lossRatio;
                  prevPacketsLostRef.current.set(peerId, { lost: totalLost, sent: prev.sent });
                }
              }
            });
          } catch {
            // ignore stats read error
          }
        }
      }

      // Adapt bitrate & resolution scale smoothly
      const current = autoBitrateRef.current;
      let nextBitrate = current.maxBitrateBps;
      let nextScale = current.scaleDownBy;

      if (worstLossRatio > 0.04 || maxRtt > 0.35) {
        nextBitrate = Math.max(1_800_000, Math.round(current.maxBitrateBps * 0.7));
        nextScale = nextBitrate < 3_000_000 ? 1.5 : 1;
      } else if (worstLossRatio < 0.01 && maxRtt < 0.15) {
        nextBitrate = Math.min(10_000_000, Math.round(current.maxBitrateBps * 1.2));
        nextScale = 1;
      }

      if (nextBitrate !== current.maxBitrateBps || nextScale !== current.scaleDownBy) {
        autoBitrateRef.current = { maxBitrateBps: nextBitrate, scaleDownBy: nextScale };
        for (const peer of peersRef.current.values()) {
          for (const sender of peer.cinemaSenders) {
            if (sender.track?.kind === 'video') {
              applyCinemaSenderQuality(sender, 'auto', autoBitrateRef.current);
            }
          }
        }
      }
    }, 4000);

    return () => clearInterval(timer);
  }, [quality, localCinemaStream]);

  // Toggle Microphone
  const toggleMic = useCallback(async () => {
    setMediaNotice(null);
    let stream = localCamStreamRef.current;

    if (!micOn) {
      if (stream && stream.getAudioTracks().length > 0) {
        stream.getAudioTracks().forEach((t) => {
          t.enabled = true;
        });
      } else {
        try {
          const audioStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          const audioTrack = audioStream.getAudioTracks()[0];
          if (audioTrack) {
            if (!stream) {
              stream = new MediaStream([audioTrack]);
              updateLocalCamStream(stream);
            } else {
              stream.addTrack(audioTrack);
              updateLocalCamStream(new MediaStream(stream.getTracks()));
            }
            syncAllPeersTracks();
          }
        } catch {
          setMediaNotice('Unable to access microphone. Check browser permissions.');
          return;
        }
      }
      setMicOn(true);
      socketRef.current?.emit('participant:media-state', {
        micOn: true,
        camStreamId: localCamStreamRef.current?.id || null,
      });
    } else {
      stream?.getAudioTracks().forEach((t) => {
        t.enabled = false;
      });
      setMicOn(false);
      socketRef.current?.emit('participant:media-state', { micOn: false });
    }
  }, [micOn, syncAllPeersTracks, updateLocalCamStream]);

  // Toggle Camera
  const toggleCam = useCallback(async () => {
    setMediaNotice(null);
    let stream = localCamStreamRef.current;

    if (!camOn) {
      try {
        const videoStream = await navigator.mediaDevices.getUserMedia({
          video: {
            width: { ideal: 640 },
            height: { ideal: 360 },
            frameRate: { ideal: 30 },
          },
        });
        const videoTrack = videoStream.getVideoTracks()[0];
        if (videoTrack) {
          if (!stream) {
            stream = new MediaStream([videoTrack]);
          } else {
            stream.getVideoTracks().forEach((t) => {
              t.stop();
              stream?.removeTrack(t);
            });
            stream.addTrack(videoTrack);
            stream = new MediaStream(stream.getTracks());
          }
          updateLocalCamStream(stream);
          syncAllPeersTracks();
          setCamOn(true);
          socketRef.current?.emit('participant:media-state', {
            camOn: true,
            camStreamId: stream.id,
          });
        }
      } catch {
        setMediaNotice('Unable to access camera. Check browser permissions.');
      }
    } else {
      if (stream) {
        stream.getVideoTracks().forEach((t) => {
          t.stop();
          stream?.removeTrack(t);
        });
        const remaining = stream.getTracks();
        const nextStream = remaining.length > 0 ? new MediaStream(remaining) : null;
        updateLocalCamStream(nextStream);
        syncAllPeersTracks();
      }
      setCamOn(false);
      socketRef.current?.emit('participant:media-state', {
        camOn: false,
        camStreamId: localCamStreamRef.current?.id || null,
      });
    }
  }, [camOn, syncAllPeersTracks, updateLocalCamStream]);

  // Quality selector change handler
  const setQuality = useCallback((nextQuality: QualityPreset) => {
    setQualityState(nextQuality);
    qualityRef.current = nextQuality;
    for (const peer of peersRef.current.values()) {
      for (const sender of peer.cinemaSenders) {
        if (sender.track?.kind === 'video') {
          applyCinemaSenderQuality(
            sender,
            nextQuality,
            nextQuality === 'auto' ? autoBitrateRef.current : undefined
          );
        }
      }
    }
  }, []);

  // Stop any active cinema stream (screen share or local file stream)
  const stopCinemaStream = useCallback(
    (clearRoomSource = true) => {
      const current = localCinemaStreamRef.current;
      if (current) {
        // Stop hardware capture tracks (screen share) without interfering with HTMLVideoElement playback unless stopped
        if (roomStateRef.current?.mediaSource.type === 'webrtc-screen') {
          current.getTracks().forEach((t) => t.stop());
        }
        updateLocalCinemaStream(null);
        syncAllPeersTracks();
        socketRef.current?.emit('participant:media-state', { cinemaStreamId: null });
      }
      if (clearRoomSource) {
        socketRef.current?.emit('media:set-source', { type: 'none' });
      }
    },
    [syncAllPeersTracks, updateLocalCinemaStream]
  );

  // Start Screen Share with Audio
  const startScreenShare = useCallback(async () => {
    setMediaNotice(null);
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setMediaNotice('Screen sharing is not supported in this browser.');
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getDisplayMedia(
        getDisplayMediaConstraints(qualityRef.current)
      );

      // Stop any previous cinema stream
      if (localCinemaStreamRef.current) {
        localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      updateLocalCinemaStream(stream);
      syncAllPeersTracks();

      socketRef.current?.emit('participant:media-state', {
        cinemaStreamId: stream.id,
      });
      socketRef.current?.emit('media:set-source', {
        type: 'webrtc-screen',
        title: 'Shared Screen',
      });

      const videoTrack = stream.getVideoTracks()[0];
      if (videoTrack) {
        videoTrack.onended = () => {
          stopCinemaStream(true);
        };
      }
    } catch (err) {
      if ((err as Error)?.name !== 'AbortError' && (err as Error)?.name !== 'NotAllowedError') {
        setMediaNotice('Could not start screen sharing.');
      }
    }
  }, [stopCinemaStream, syncAllPeersTracks, updateLocalCinemaStream]);

  // Attach captured MediaStream from local chosen video file
  const startLocalFileBroadcast = useCallback(
    (fileName: string, capturedStream: MediaStream) => {
      setMediaNotice(null);
      if (
        localCinemaStreamRef.current &&
        roomStateRef.current?.mediaSource.type === 'webrtc-screen'
      ) {
        localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
      }

      updateLocalCinemaStream(capturedStream);
      syncAllPeersTracks();

      socketRef.current?.emit('participant:media-state', {
        cinemaStreamId: capturedStream.id,
      });
      socketRef.current?.emit('media:set-source', {
        type: 'webrtc-file',
        title: fileName,
      });
    },
    [syncAllPeersTracks, updateLocalCinemaStream]
  );

  // Playback and room control actions
  const setMediaSource = useCallback(
    (source: MediaSource) => {
      if (source.type !== 'webrtc-file' && source.type !== 'webrtc-screen') {
        if (localCinemaStreamRef.current) {
          if (roomStateRef.current?.mediaSource.type === 'webrtc-screen') {
            localCinemaStreamRef.current.getTracks().forEach((t) => t.stop());
          }
          updateLocalCinemaStream(null);
          syncAllPeersTracks();
          socketRef.current?.emit('participant:media-state', { cinemaStreamId: null });
        }
      }
      socketRef.current?.emit('media:set-source', source);
    },
    [syncAllPeersTracks, updateLocalCinemaStream]
  );

  const emitPlaybackUpdate = useCallback((payload: PlaybackUpdatePayload) => {
    socketRef.current?.emit('playback:update', payload);
  }, []);

  const emitPlaybackHeartbeat = useCallback(
    (payload: { position: number; isPlaying: boolean; playbackRate: number }) => {
      socketRef.current?.emit('playback:heartbeat', payload);
    },
    []
  );

  const toggleGuestControl = useCallback((allow: boolean) => {
    socketRef.current?.emit('room:toggle-guest-control', { allow });
  }, []);

  const sendChatMessage = useCallback((text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    socketRef.current?.emit('chat:send', { text: trimmed });
  }, []);

  const leaveRoom = useCallback(() => {
    socketRef.current?.emit('room:leave');
    socketRef.current?.disconnect();
  }, []);

  const me: Participant | undefined = roomState?.participants.find((p) => p.id === socketId);
  const isHost = Boolean(me?.isHost);
  const canControl = Boolean(isHost || roomState?.guestsCanControl);

  return {
    socketId,
    connected,
    joinError,
    roomState,
    clockOffsetMs,
    unreadCount,
    me,
    isHost,
    canControl,
    micOn,
    camOn,
    quality,
    turnConfigured,
    mediaNotice,
    clearMediaNotice: () => setMediaNotice(null),
    localCamStream,
    localCinemaStream,
    remoteCamStreams,
    remoteCinemaStream,
    toggleMic,
    toggleCam,
    setQuality,
    startScreenShare,
    startLocalFileBroadcast,
    stopCinemaStream,
    setMediaSource,
    emitPlaybackUpdate,
    emitPlaybackHeartbeat,
    toggleGuestControl,
    sendChatMessage,
    leaveRoom,
  };
}
